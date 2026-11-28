import unittest
from datetime import datetime, timedelta, timezone

from prune_feishu_images import select_images


NOW = datetime(2026, 11, 28, tzinfo=timezone.utc)


def image(number, *, age=None, tag=None):
    return {
        "id": f"image_{number}",
        "digest": f"sha256:{number:064x}",
        "createdAt": int((NOW - timedelta(days=age if age is not None else number)).timestamp() * 1000),
        "tags": [{"name": tag or f"{number:012x}"}],
    }


class RegistryRetentionTests(unittest.TestCase):
    def test_handles_vercel_deployment_tags_and_manifest_digests(self):
        records = [
            {
                "id": f"image_{n}",
                "manifestDigest": f"sha256:{n:064x}",
                "createdAt": (NOW - timedelta(days=n)).isoformat(),
                "tags": [f"dpl_{n:027d}"],
            }
            for n in range(1, 24)
        ]
        candidates = select_images(
            records, live_digest=records[-1]["manifestDigest"],
            rollback_tags={records[-2]["tags"][0]}, now=NOW,
        )
        self.assertEqual([record["id"] for record in candidates], ["image_21"])

    def test_protects_live_rollback_recent_and_named_images(self):
        records = [image(n) for n in range(1, 33)]
        records.append(image(33, tag="keep-for-release"))
        records.append(image(34, age=2))
        candidates = select_images(
            records, live_digest=image(32)["digest"], rollback_tags={f"{31:012x}"}, now=NOW
        )
        self.assertEqual([record["id"] for record in candidates], [
            "image_30", "image_29", "image_28", "image_27", "image_26",
            "image_25", "image_24", "image_23", "image_22", "image_21",
        ])

    def test_refuses_to_prune_without_matching_live_image(self):
        with self.assertRaisesRegex(ValueError, "live"):
            select_images([image(1)], live_digest=image(2)["digest"], rollback_tags=set(), now=NOW)

    def test_skips_new_images_even_when_retention_count_is_exceeded(self):
        records = [image(n, age=1) for n in range(1, 33)]
        self.assertEqual(select_images(
            records, live_digest=image(32)["digest"], rollback_tags=set(), now=NOW
        ), [])


if __name__ == "__main__":
    unittest.main()
