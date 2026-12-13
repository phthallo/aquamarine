const TIMER_NAMES = new Set(["setTimeout"]);
const TIMER_HOSTS = new Set(["window", "globalThis", "self"]);

function timerName(callee) {
  if (callee.type === "Identifier") return callee.name;
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    TIMER_HOSTS.has(callee.object.name)
  ) {
    return callee.property.name;
  }
  return null;
}

function isZeroDelay(args) {
  if (args.length < 2) return true;
  const delay = args[1];
  return delay.type === "Literal" && delay.value === 0;
}

const noZeroDelayTimer = {
  meta: {
    type: "problem",
    docs: { description: "Disallow setTimeout with no delay or a delay of 0." },
    messages: {
      zeroDelay:
        "A setTimeout with no delay usually hides an ordering problem, and copies of it pile up. " +
        "Fix the order instead: wait for the element with a ref callback or onMount, or react to " +
        "the state change with createEffect and on. If the work must run after the browser finishes " +
        "dispatching the current event, such as the click that follows a pointerup, call nextTask " +
        "from src/next_task.ts.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const name = timerName(node.callee);
        if (name && TIMER_NAMES.has(name) && isZeroDelay(node.arguments)) {
          context.report({ node, messageId: "zeroDelay" });
        }
      },
    };
  },
};

function isSetterCall(node) {
  return node?.type === "CallExpression" && node.callee.type === "Identifier" && /^set[A-Z]/.test(node.callee.name);
}

function onlySets(node) {
  if (!node) return true;
  switch (node.type) {
    case "BlockStatement":
      return node.body.length > 0 && node.body.every(onlySets);
    case "ExpressionStatement":
      return isSetterCall(node.expression);
    case "IfStatement":
      return onlySets(node.consequent) && onlySets(node.alternate);
    default:
      return isSetterCall(node);
  }
}

function effectBody(call) {
  let fn = call.arguments[0];
  if (fn?.type === "CallExpression" && fn.callee.type === "Identifier" && fn.callee.name === "on") fn = fn.arguments[1];
  if (fn?.type !== "ArrowFunctionExpression" && fn?.type !== "FunctionExpression") return null;
  return fn.body;
}

const noEffectOnlySetsSignal = {
  meta: {
    type: "suggestion",
    docs: { description: "Disallow effects whose only work is setting signals." },
    messages: {
      onlySets:
        "This effect only sets signals, so the value is a step behind for one render and copies of the pattern spread. " +
        "Derive the value with createMemo or a plain function. For state that starts over when something changes, " +
        "use signalPer(key, initial) from src/signal_per.ts.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type !== "Identifier" || node.callee.name !== "createEffect") return;
        const body = effectBody(node);
        if (body && onlySets(body)) context.report({ node, messageId: "onlySets" });
      },
    };
  },
};

export default {
  meta: { name: "aquamarine" },
  rules: { "no-zero-delay-timer": noZeroDelayTimer, "no-effect-only-sets-signal": noEffectOnlySetsSignal },
};
