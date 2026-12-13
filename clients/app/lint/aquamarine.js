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

export default {
  meta: { name: "aquamarine" },
  rules: { "no-zero-delay-timer": noZeroDelayTimer },
};
