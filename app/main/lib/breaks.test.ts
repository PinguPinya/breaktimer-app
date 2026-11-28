import type { PowerMonitor } from "electron";
import moment from "moment";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultSettings,
  NotificationType,
  Settings,
} from "../../types/settings";

const harness = vi.hoisted(() => ({
  buildTray: vi.fn(),
  createBreakWindows: vi.fn(),
  getSystemIdleState: vi.fn<PowerMonitor["getSystemIdleState"]>(() => "active"),
  powerMonitor: {} as Pick<PowerMonitor, "getSystemIdleState">,
  settings: {} as Settings,
}));

vi.mock("electron", () => ({}));
vi.mock("electron-log", () => ({ default: { info: vi.fn() } }));
vi.mock("./ipc", () => ({ sendIpc: vi.fn() }));
vi.mock("./notifications", () => ({ showNotification: vi.fn() }));
vi.mock("./store", () => ({ getSettings: () => harness.settings }));
vi.mock("./tray", () => ({ buildTray: harness.buildTray }));
vi.mock("./windows", () => ({
  createBreakWindows: harness.createBreakWindows,
}));

describe("manual breaks", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    harness.settings = {
      ...defaultSettings,
      notificationType: NotificationType.Popup,
    };
  });

  it("starts immediately without waiting for the automatic scheduler", async () => {
    const breaks = await import("./breaks.js");

    breaks.startBreakNow();

    expect(harness.createBreakWindows).toHaveBeenCalledOnce();
    expect(breaks.isHavingBreak()).toBe(true);
    expect(breaks.wasStartedFromTray()).toBe(true);
    expect(
      Math.abs(breaks.getBreakTime()?.diff(moment()) ?? Infinity),
    ).toBeLessThan(1000);
  });
});

describe("system suspension", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-24T09:00:00Z"));
    vi.resetModules();
    vi.clearAllMocks();
    harness.getSystemIdleState.mockReturnValue("active");
    harness.powerMonitor = {
      getSystemIdleState: harness.getSystemIdleState,
    };
    harness.settings = {
      ...defaultSettings,
      breakFrequencySeconds: 60,
      idleResetLengthSeconds: 5,
      workingHoursEnabled: false,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not count a long suspension as active time", async () => {
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    vi.setSystemTime(new Date("2026-08-24T09:02:00Z"));
    vi.advanceTimersByTime(1000);

    expect(breaks.getTimeSinceLastCompletedBreak()).toBe(0);
    expect(breaks.getBreakTime()?.diff(moment(), "seconds")).toBe(60);
  });

  it("detects suspension even if the machine was already locked", async () => {
    harness.getSystemIdleState.mockReturnValue("locked");
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    vi.setSystemTime(new Date("2026-08-24T09:02:00Z"));
    vi.advanceTimersByTime(1000);

    expect(breaks.getTimeSinceLastCompletedBreak()).toBe(0);
  });
});

describe("long break cycles", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-24T09:00:00Z"));
    vi.resetModules();
    vi.clearAllMocks();
    harness.getSystemIdleState.mockReturnValue("active");
    harness.powerMonitor = {
      getSystemIdleState: harness.getSystemIdleState,
    };
    harness.settings = {
      ...defaultSettings,
      notificationType: NotificationType.Popup,
      breakFrequencySeconds: 25 * 60,
      breakLengthSeconds: 5 * 60,
      longBreaksEnabled: true,
      longBreakInterval: 3,
      longBreakLengthSeconds: 15 * 60,
      workingHoursEnabled: false,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("schedules 2 short breaks followed by a long break and then resets", async () => {
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);

    // Session 1 -> short break
    expect(breaks.getBreakCycleStatus()).toEqual({
      currentSession: 1,
      totalSessions: 3,
      isLongBreakNext: false,
    });
    expect(breaks.getBreakLengthSeconds()).toBe(5 * 60);

    breaks.startBreakNow();
    expect(breaks.isCurrentBreakLong()).toBe(false);
    breaks.completeBreakTracking(5 * 60 * 1000);
    breaks.endPopupBreak();

    // Session 2 -> short break
    expect(breaks.getBreakCycleStatus()).toEqual({
      currentSession: 2,
      totalSessions: 3,
      isLongBreakNext: false,
    });
    expect(breaks.getBreakLengthSeconds()).toBe(5 * 60);

    breaks.startBreakNow();
    expect(breaks.isCurrentBreakLong()).toBe(false);
    breaks.completeBreakTracking(5 * 60 * 1000);
    breaks.endPopupBreak();

    // Session 3 -> long break
    expect(breaks.getBreakCycleStatus()).toEqual({
      currentSession: 3,
      totalSessions: 3,
      isLongBreakNext: true,
    });
    expect(breaks.getBreakLengthSeconds()).toBe(15 * 60);

    breaks.startBreakNow();
    expect(breaks.isCurrentBreakLong()).toBe(true);
    expect(breaks.getBreakLengthSeconds()).toBe(15 * 60);
    breaks.completeBreakTracking(15 * 60 * 1000);
    breaks.endPopupBreak();

    // Back to Session 1 -> short break
    expect(breaks.getBreakCycleStatus()).toEqual({
      currentSession: 1,
      totalSessions: 3,
      isLongBreakNext: false,
    });
    expect(breaks.getBreakLengthSeconds()).toBe(5 * 60);
  });

  it("does not advance the cycle when a break is snoozed or cancelled early", async () => {
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);

    // Snooze break 1
    breaks.startBreakNow();
    breaks.postponeBreak("snoozed");
    breaks.endPopupBreak();
    expect(breaks.getBreakCycleStatus()?.currentSession).toBe(1);

    // Cancel break 1 too early (< 50% of 5m)
    breaks.startBreakNow();
    breaks.completeBreakTracking(60 * 1000);
    breaks.endPopupBreak();
    expect(breaks.getBreakCycleStatus()?.currentSession).toBe(1);
  });

  it("requires half of longBreakLengthSeconds to complete a long break", async () => {
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);

    // Complete 2 short breaks to reach long break
    for (let i = 0; i < 2; i++) {
      breaks.startBreakNow();
      breaks.completeBreakTracking(5 * 60 * 1000);
      breaks.endPopupBreak();
    }
    expect(breaks.isNextBreakLong()).toBe(true);

    // Only 5 minutes of a 15-minute long break (< 7.5 min) should not reset cycle
    breaks.startBreakNow();
    breaks.completeBreakTracking(5 * 60 * 1000);
    breaks.endPopupBreak();
    expect(breaks.isNextBreakLong()).toBe(true);

    // 8 minutes of a 15-minute long break (>= 7.5 min) completes and resets cycle
    breaks.startBreakNow();
    breaks.completeBreakTracking(8 * 60 * 1000);
    breaks.endPopupBreak();
    expect(breaks.isNextBreakLong()).toBe(false);
    expect(breaks.getBreakCycleStatus()?.currentSession).toBe(1);
  });

  it("supports starting a long break manually and resetting the cycle", async () => {
    const breaks = await import("./breaks.js");
    breaks.initBreaks(harness.powerMonitor);

    // Complete 1 short break -> session 2
    breaks.startBreakNow();
    breaks.completeBreakTracking(5 * 60 * 1000);
    breaks.endPopupBreak();
    expect(breaks.getBreakCycleStatus()?.currentSession).toBe(2);

    // Trigger long break manually -> completes and resets to session 1
    breaks.startBreakNow(true);
    expect(breaks.isCurrentBreakLong()).toBe(true);
    expect(breaks.getBreakLengthSeconds()).toBe(15 * 60);
    breaks.completeBreakTracking(15 * 60 * 1000);
    breaks.endPopupBreak();
    expect(breaks.getBreakCycleStatus()?.currentSession).toBe(1);

    // Advance to session 2, then reset manually
    breaks.startBreakNow();
    breaks.completeBreakTracking(5 * 60 * 1000);
    breaks.endPopupBreak();
    expect(breaks.getBreakCycleStatus()?.currentSession).toBe(2);

    breaks.resetBreakCycle();
    expect(breaks.getBreakCycleStatus()?.currentSession).toBe(1);
  });

  it("resets the cycle on system suspension", async () => {
    const breaks = await import("./breaks.js");
    harness.settings.breakFrequencySeconds = 60;
    harness.settings.idleResetLengthSeconds = 5;
    breaks.initBreaks(harness.powerMonitor);
    vi.advanceTimersByTime(1000);

    // Advance to session 2
    breaks.startBreakNow();
    breaks.completeBreakTracking(5 * 60 * 1000);
    breaks.endPopupBreak();
    expect(breaks.getBreakCycleStatus()?.currentSession).toBe(2);

    // Suspend longer than breakFrequencySeconds
    vi.setSystemTime(new Date("2026-08-24T09:05:00Z"));
    vi.advanceTimersByTime(1000);
    expect(breaks.getBreakCycleStatus()?.currentSession).toBe(1);
  });
});
