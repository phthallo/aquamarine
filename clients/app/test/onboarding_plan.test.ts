import { describe, expect, it } from "vitest";
import { answerProjects, mergeFacts, uniqueFacts, type Fact } from "../src/onboarding_plan";

const note = (text: string, question: Fact["question"] = "days"): Fact => ({ question, text, kind: "note" });
const project = (name: string, question: Fact["question"] = "working_on", ends?: string): Fact =>
  ({ question, text: name, kind: "project", value: { name, ...(ends && { ends }) } });

describe("uniqueFacts", () => {
  it.each([
    ["Needs to spend at least 1-2 hours every day answering questions and resolving bugs.", "Needs at least 1-2 hours every day to answer questions and resolve bugs."],
    ["Keeps losing track of email replies", "keeps losing track of email replies!"],
    ["Walks the dog every morning before work", "Walks the dog before work every morning"],
    ["Reviews pull requests for Voyage on Fridays", "Reviews Voyage pull requests on Fridays"],
    ["Café shifts on weekends", "Cafe shifts on the weekends"],
  ])("keeps one of %j and %j", (a, b) => {
    expect(uniqueFacts([note(a), note(b)]).map((f) => f.text)).toEqual([a]);
  });

  it.each([
    ["Needs 1-2 hours every day answering questions and resolving bugs", "Needs 3-4 hours every day answering questions and resolving bugs"],
    ["Has a long call with the design team every Monday", "Has a long call with the design team every Tuesday"],
    ["Has a weekly call with Sam about the voyage review queue", "Has a weekly call with Alex about the voyage review queue"],
    ["Hands in the thesis draft in March", "Hands in the thesis draft in May"],
    ["Forgets to reply to emails", "Forgets to pay bills"],
  ])("keeps both %j and %j", (a, b) => {
    expect(uniqueFacts([note(a), note(b)]).map((f) => f.text)).toEqual([a, b]);
  });

  it("keeps one project per name, whatever its case and spacing, with the end month either said", () => {
    const facts = uniqueFacts([project("voyage (ysws program)"), project("Aquamarine"), project("Voyage  (YSWS Program)", "days", "2027-03")]);
    expect(facts.map((f) => f.value)).toEqual([{ name: "voyage (ysws program)", ends: "2027-03" }, { name: "Aquamarine" }]);
  });

  it("keeps a project and a note of the same words apart", () => {
    expect(uniqueFacts([project("Thesis"), note("Thesis")])).toHaveLength(2);
  });
});

describe("mergeFacts", () => {
  it("replaces a question's facts with the new reply's and drops what other questions already hold", () => {
    const before = [project("Voyage"), note("Needs to spend at least 1-2 hours every day answering questions.", "working_on"), note("Gym on Mondays")];
    const after = mergeFacts(before, "days", [project("voyage", "days"), note("Needs at least 1-2 hours every day to answer questions."), note("Lab on Tuesdays")]);
    expect(after.map((f) => f.text)).toEqual(["Voyage", "Needs to spend at least 1-2 hours every day answering questions.", "Lab on Tuesdays"]);
  });
});

describe("answerProjects", () => {
  it.each([
    ["Finishing my thesis draft and moving flats in January", ["Finishing my thesis draft", "Moving flats in January"]],
    ["thesis, garden", ["Thesis", "Garden"]],
    ["Thesis, garden and moving", ["Thesis", "Garden", "Moving"]],
    ["Thesis, garden, and moving.", ["Thesis", "Garden", "Moving"]],
    ["thesis;garden ; tax return", ["Thesis", "Garden", "Tax return"]],
    ["Thesis AND garden", ["Thesis", "Garden"]],
    ["Sandy's brand launch", ["Sandy's brand launch"]],
    ["Thesis and thesis", ["Thesis"]],
    ["Thesis, chapter 4, due May\nMoving flat", ["Thesis, chapter 4, due May", "Moving flat"]],
    ["  \n Garden and tools \n", ["Garden", "Tools"]],
    ["", []],
    [null, []],
  ])("%j gives %j", (answer, projects) => {
    expect(answerProjects(answer)).toEqual(projects);
  });
});
