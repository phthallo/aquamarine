import { describe, expect, it } from "vitest";
import { answerProjects } from "../src/onboarding_plan";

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
