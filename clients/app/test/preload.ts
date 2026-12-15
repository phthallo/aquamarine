// The app loads some screens and editors with a dynamic import. The first
// one in a test run transforms the module and its imports, which outlasts a
// test's short waits, so a test passes only when an earlier test has already
// loaded that module. A file that renders lazy modules loads them in
// beforeAll, and the app's own import then resolves from the module cache.
const modules = import.meta.glob(["../src/**/*.ts", "../src/**/*.tsx", "!../src/**/*.d.ts"]);

/** Loads modules by their path under src without the extension, e.g. "screens/onboarding". */
export async function preload(...paths: string[]): Promise<void> {
  await Promise.all(paths.map((path) => {
    const load = modules[`../src/${path}.tsx`] ?? modules[`../src/${path}.ts`];
    if (!load) throw new Error(`preload: no module src/${path}`);
    return load();
  }));
}
