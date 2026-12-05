import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import transform from "./safe-css-hmr-loader.cjs";

const require = createRequire(import.meta.url);
const runtimePath = require.resolve(
  "next/dist/compiled/mini-css-extract-plugin/hmr/hotModuleReplacement.js",
);
const runtimeSource = fs.readFileSync(runtimePath, "utf8");
const patchedRuntimeSource = transform(runtimeSource);

assert.notEqual(patchedRuntimeSource, runtimeSource);
assert.match(patchedRuntimeSource, /e\.remove\(\)/);
assert.doesNotMatch(patchedRuntimeSource, /e\.parentNode\.removeChild\(e\)/);

function createEnvironment() {
  const createdClones = [];
  let nextTimerId = 1;
  const timers = new Map();
  const parent = {
    children: [],
    appendCount: 0,
    insertCount: 0,
    removeCount: 0,
    appendChild(node) {
      this.appendCount += 1;
      this.children.push(node);
      node.parentNode = this;
      return node;
    },
    insertBefore(node, referenceNode) {
      this.insertCount += 1;
      const index = this.children.indexOf(referenceNode);
      assert.notEqual(index, -1, "replacement should be inserted before a child");
      this.children.splice(index, 0, node);
      node.parentNode = this;
      return node;
    },
    removeChild(node) {
      this.removeCount += 1;
      const index = this.children.indexOf(node);
      assert.notEqual(index, -1, "removed stylesheet should still be attached");
      this.children.splice(index, 1);
      node.parentNode = null;
      return node;
    },
  };

  function createLink(href) {
    const eventHandlers = new Map();
    return {
      href,
      parentNode: null,
      removeCalls: 0,
      isLoaded: undefined,
      addEventListener(type, handler) {
        eventHandlers.set(type, handler);
      },
      dispatch(type) {
        const handler = eventHandlers.get(type);
        assert.equal(typeof handler, "function", `clone should listen for ${type}`);
        return handler();
      },
      remove() {
        this.removeCalls += 1;
        if (this.parentNode) {
          this.parentNode.removeChild(this);
        }
      },
    };
  }

  const original = createLink("http://localhost/styles.css");
  original.cloneNode = function cloneNode() {
    const clone = createLink(this.href);
    createdClones.push(clone);
    return clone;
  };
  parent.children.push(original);
  original.parentNode = parent;

  return {
    document: {
      currentScript: { src: "http://localhost/app.js" },
      querySelectorAll(selector) {
        assert.equal(selector, "link");
        return [original];
      },
      getElementsByTagName() {
        return [];
      },
    },
    original,
    parent,
    createdClones,
    clearTimeoutCalls: 0,
    setTimeoutCalls: [],
    setTimeout(callback, delay) {
      const id = nextTimerId;
      nextTimerId += 1;
      timers.set(id, { callback, delay });
      this.setTimeoutCalls.push({ id, delay });
      return id;
    },
    clearTimeout(id) {
      this.clearTimeoutCalls += 1;
      timers.delete(id);
    },
    pendingTimerCount() {
      return timers.size;
    },
    runPendingTimer() {
      assert.equal(timers.size, 1, "debounce should leave one pending update");
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      timer.callback();
      return timer;
    },
  };
}

function loadRuntime(source, environment) {
  const runtimeModule = { exports: {} };
  vm.runInNewContext(source, {
    __dirname: path.dirname(runtimePath),
    clearTimeout: environment.clearTimeout.bind(environment),
    console: { log() {} },
    document: environment.document,
    module: runtimeModule,
    exports: runtimeModule.exports,
    setTimeout: environment.setTimeout.bind(environment),
  }, { filename: runtimePath });
  assert.equal(typeof runtimeModule.exports, "function");
  return runtimeModule.exports;
}

function prepareScenario(source) {
  const environment = createEnvironment();
  const hmr = loadRuntime(source, environment);
  const update = hmr("app", { locals: true });
  assert.equal(typeof update, "function");

  update();
  update();
  assert.deepEqual(environment.setTimeoutCalls.map(({ delay }) => delay), [50, 50]);
  assert.equal(environment.clearTimeoutCalls, 2);
  assert.equal(environment.pendingTimerCount(), 1);
  environment.runPendingTimer();

  assert.equal(environment.createdClones.length, 1);
  const clone = environment.createdClones[0];
  assert.equal(clone.parentNode, environment.parent);
  assert.equal(environment.parent.children.includes(clone), true);

  return { clone, environment };
}

function expectTypeError(callback, event) {
  let error;
  try {
    callback();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `original runtime should throw on clone ${event}`);
  assert.equal(error.name, "TypeError");
  assert.match(error.message, /parentNode|removeChild/);
}

for (const event of ["load", "error"]) {
  const { clone, environment } = prepareScenario(runtimeSource);
  environment.parent.removeChild(environment.original);
  expectTypeError(() => clone.dispatch(event), event);

  const duplicateEvent = event === "load" ? "error" : "load";
  assert.doesNotThrow(() => clone.dispatch(duplicateEvent));
  assert.equal(environment.original.parentNode, null);
  assert.equal(environment.parent.children.includes(clone), true);
}

for (const event of ["load", "error"]) {
  const { clone, environment } = prepareScenario(patchedRuntimeSource);
  environment.parent.removeChild(environment.original);
  assert.doesNotThrow(() => clone.dispatch(event));

  const duplicateEvent = event === "load" ? "error" : "load";
  assert.doesNotThrow(() => clone.dispatch(duplicateEvent));
  assert.equal(environment.original.removeCalls, 1);
  assert.equal(environment.original.parentNode, null);
  assert.deepEqual(environment.parent.children, [clone]);
}

for (const event of ["load", "error"]) {
  const { clone, environment } = prepareScenario(patchedRuntimeSource);
  assert.doesNotThrow(() => clone.dispatch(event));

  const duplicateEvent = event === "load" ? "error" : "load";
  assert.doesNotThrow(() => clone.dispatch(duplicateEvent));
  assert.equal(environment.original.removeCalls, 1);
  assert.equal(environment.original.parentNode, null);
  assert.deepEqual(environment.parent.children, [clone]);
  assert.equal(clone.parentNode, environment.parent);
}

console.log("safe CSS HMR loader regression tests passed");
