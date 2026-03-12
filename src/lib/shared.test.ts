import { expect, test } from "bun:test";
import {
  getBonusEligibleXp,
  getWeeklyDropStatus,
  getXpBonusState,
  hasLevelGain,
  XP_PER_LEVEL,
} from "./shared.ts";

test("hasLevelGain returns true when gained XP crosses a level boundary", () => {
  expect(hasLevelGain(5 * XP_PER_LEVEL + 3000, 5 * XP_PER_LEVEL + 5000)).toBe(true);
});

test("getWeeklyDropStatus returns true after gaining a level even below 5000 weekly XP", () => {
  expect(
    getWeeklyDropStatus({
      weekStartTotalXp: 5 * XP_PER_LEVEL + 3000,
      weekMinObservedTotalXp: 5 * XP_PER_LEVEL + 3000,
      totalXp: 6 * XP_PER_LEVEL,
    }),
  ).toBe(true);
});

test("getWeeklyDropStatus returns false when no level was gained from a known week start", () => {
  expect(
    getWeeklyDropStatus({
      weekStartTotalXp: 5 * XP_PER_LEVEL + 3000,
      weekMinObservedTotalXp: 5 * XP_PER_LEVEL + 3000,
      totalXp: 5 * XP_PER_LEVEL + 4999,
    }),
  ).toBe(false);
});

test("getWeeklyDropStatus stays unknown when the week start is missing and no level gain was observed", () => {
  expect(
    getWeeklyDropStatus({
      weekStartTotalXp: null,
      weekMinObservedTotalXp: 5 * XP_PER_LEVEL + 3000,
      totalXp: 5 * XP_PER_LEVEL + 4999,
    }),
  ).toBeNull();
});

test("getWeeklyDropStatus becomes true when a level gain was observed even if week start is missing", () => {
  expect(
    getWeeklyDropStatus({
      weekStartTotalXp: null,
      weekMinObservedTotalXp: 5 * XP_PER_LEVEL + 3000,
      totalXp: 6 * XP_PER_LEVEL + 100,
    }),
  ).toBe(true);
});

test("getXpBonusState switches at the configured weekly XP thresholds", () => {
  expect(getXpBonusState(0)).toBe("4x");
  expect(getXpBonusState(4499)).toBe("4x");
  expect(getXpBonusState(4500)).toBe("2x");
  expect(getXpBonusState(7499)).toBe("2x");
  expect(getXpBonusState(7500)).toBe("1x");
  expect(getXpBonusState(11166)).toBe("1x");
  expect(getXpBonusState(11167)).toBe("overload");
});

test("getBonusEligibleXp subtracts mission XP and never goes below zero", () => {
  expect(getBonusEligibleXp(6000, 1500)).toBe(4500);
  expect(getBonusEligibleXp(1000, 1500)).toBe(0);
});
