"""Prune superseded Feishu worker builds from one Vercel project."""

import argparse
import json
import os
import re
import subprocess
from datetime import datetime, timedelta, timezone


REPOSITORY = "daemon.feishu"
KEEP_IMAGES = 20
KEEP_ROLLBACKS = 10
MIN_AGE = timedelta(days=7)
MAX_DELETIONS = 10
BUILD_TAG = re.compile(r"(?:[0-9a-f]{12}|dpl_[A-Za-z0-9]{27})")


def created_at(record):
    value = record["createdAt"]
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value / 1000, timezone.utc)
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def image_digest(image):
    return image.get("manifestDigest") or image.get("digest")


def select_images(images, *, live_digest, rollback_tags, now):
    if not live_digest or not any(image_digest(image) == live_digest for image in images):
        raise ValueError("The live Feishu image was not found in the target registry.")

    recent_first = sorted(images, key=created_at, reverse=True)
    candidates = []
    for image in reversed(recent_first[KEEP_IMAGES:]):
        tags = {tag if isinstance(tag, str) else tag["name"] for tag in image["tags"]}
        if image_digest(image) == live_digest or tags & rollback_tags:
            continue
        if not tags or not all(BUILD_TAG.fullmatch(tag) for tag in tags):
            continue
        if now - created_at(image) >= MIN_AGE:
            candidates.append(image)
    return candidates[:MAX_DELETIONS]


def vercel_json(scope, *args):
    command = ["vercel", *args, "--scope", scope]
    if token := os.environ.get("VERCEL_TOKEN"):
        command.extend(["--token", token])
    result = subprocess.run(command, capture_output=True, text=True, timeout=60)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Vercel CLI request failed.")
    return json.loads(result.stdout)


def production_image(scope, project):
    result = vercel_json(scope, "daemons", "inspect", "feishu", "-p", project, "--json")
    daemon = result["daemon"]
    image = daemon["config"]["image"]["resolved"]
    prefix = f"vcr.vercel.com/{scope}/{project}/{REPOSITORY}@"
    if not image.startswith(prefix):
        raise ValueError("The live Feishu daemon references a different registry.")
    return daemon["deploymentId"], image.removeprefix(prefix)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--team", required=True)
    parser.add_argument("--project", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    project = vercel_json(args.team, "api", f"/v9/projects/{args.project}")
    initial = production_image(args.team, args.project)
    response = vercel_json(
        args.team, "api", f"/v6/deployments?projectId={project['id']}&target=production&limit=100"
    )
    deployments = [entry for entry in response["deployments"] if entry["state"] == "READY"]
    if not any(entry["uid"] == initial[0] for entry in deployments):
        raise ValueError("The active daemon deployment is absent from ready production deployments.")
    rollback_tags = {entry["uid"] for entry in deployments[:KEEP_ROLLBACKS]} | {
        sha[:12]
        for entry in deployments[:KEEP_ROLLBACKS]
        if (sha := entry.get("meta", {}).get("githubCommitSha") or entry.get("meta", {}).get("gitCommitSha"))
    }

    listing = vercel_json(args.team, "vcr", "image", "ls", REPOSITORY, "-p", args.project,
                          "--limit", "100", "--json")
    if listing.get("pagination", {}).get("next"):
        raise ValueError("The registry listing is incomplete.")
    candidates = select_images(
        listing["images"], live_digest=initial[1], rollback_tags=rollback_tags,
        now=datetime.now(timezone.utc),
    )
    print(f"Registry images: {len(listing['images'])}. Eligible this run: {len(candidates)}.")
    for image in candidates:
        if not args.apply:
            print(f"Would delete {image['id']}")
            continue
        if production_image(args.team, args.project) != initial:
            raise ValueError("Production changed during cleanup. Retry with a fresh registry snapshot.")
        vercel_json(args.team, "vcr", "image", "delete", REPOSITORY, image["id"],
                   "-p", args.project, "--yes", "--json")
        print(f"Deleted {image['id']}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, KeyError, subprocess.TimeoutExpired) as error:
        raise SystemExit(str(error)) from None
