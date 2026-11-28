import { PowerMonitor } from "electron";
import log from "electron-log";
import moment from "moment";
import { BreakTime } from "../../types/breaks";
import { IpcChannel } from "../../types/ipc";
import {
  DayConfig,
  NotificationType,
  Settings,
  SoundType,
} from "../../types/settings";
import { sendIpc } from "./ipc";
import { showNotification } from "./notifications";
import { getSettings } from "./store";
import { buildTray } from "./tray";
import { createBreakWindows } from "./windows";

// Helper function to strip HTML tags from text
function stripHtml(html: string): string {
  // First convert <br> tags to spaces
  return html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .trim();
}

type SystemIdleMonitor = Pick<PowerMonitor, "getSystemIdleState">;

let powerMonitor: SystemIdleMonitor;
let breakTime: BreakTime = null;
let havingBreak = false;
let postponedCount = 0;
let idleStart: Date | null = null;
let lockStart: Date | null = null;
let lastTick: Date | null = null;
let startedFromTray = false;
let completedShortBreaks = 0;
let currentBreakIsLong = false;

let lastCompletedBreakTime: Date | null = new Date();
let currentBreakStartTime: Date | null = null;

function getNormalizedLongBreakInterval(settings: Settings): number {
  return Math.max(Math.floor(settings.longBreakInterval || 3), 2);
}

export function isNextBreakLong(): boolean {
  const settings: Settings = getSettings();
  if (!settings.longBreaksEnabled) {
    return false;
  }
  return completedShortBreaks >= getNormalizedLongBreakInterval(settings) - 1;
}

export function isCurrentBreakLong(): boolean {
  return havingBreak ? currentBreakIsLong : isNextBreakLong();
}

export interface BreakCycleStatus {
  currentSession: number;
  totalSessions: number;
  isLongBreakNext: boolean;
}

export function getBreakCycleStatus(): BreakCycleStatus | null {
  const settings: Settings = getSettings();
  if (!settings.longBreaksEnabled) {
    return null;
  }
  const totalSessions = getNormalizedLongBreakInterval(settings);
  const clampedCompleted = Math.min(completedShortBreaks, totalSessions - 1);
  return {
    currentSession: clampedCompleted + 1,
    totalSessions,
    isLongBreakNext: clampedCompleted >= totalSessions - 1,
  };
}

export function resetBreakCycle(context = "Break cycle reset"): void {
  completedShortBreaks = 0;
  log.info(context);
  buildTray();
}

export function getBreakTime(): BreakTime {
  return breakTime;
}

export function getBreakLengthSeconds(): number {
  const settings: Settings = getSettings();
  if (isCurrentBreakLong()) {
    return settings.longBreakLengthSeconds || settings.breakLengthSeconds;
  }
  return settings.breakLengthSeconds;
}

export function getTimeSinceLastBreak(): number | null {
  const now = moment();
  const lastBreak = moment(lastCompletedBreakTime);
  return now.diff(lastBreak, "seconds");
}

export function getTimeSinceLastCompletedBreak(): number | null {
  const now = moment();
  const lastBreak = moment(lastCompletedBreakTime);
  return now.diff(lastBreak, "seconds");
}

export function startBreakTracking(): void {
  currentBreakStartTime = new Date();
}

export function resetTimeSinceLastBreak(context: string): void {
  lastCompletedBreakTime = new Date();
  log.info(context);
  buildTray();
}

function advanceBreakCycle(): void {
  const settings = getSettings();
  if (!settings.longBreaksEnabled) {
    completedShortBreaks = 0;
    return;
  }

  if (currentBreakIsLong) {
    completedShortBreaks = 0;
    log.info("Long break completed; break cycle reset to session 1");
  } else {
    const totalSessions = getNormalizedLongBreakInterval(settings);
    completedShortBreaks = Math.min(
      completedShortBreaks + 1,
      totalSessions - 1,
    );
    log.info(
      `Short break completed [completedShortBreaks=${completedShortBreaks}/${totalSessions - 1}]`,
    );
  }
}

function markBreakCompleted(context: string): void {
  advanceBreakCycle();
  resetTimeSinceLastBreak(context);
  currentBreakStartTime = null;
}

export function completeBreakTracking(breakDurationMs: number): void {
  if (!currentBreakStartTime) return;

  const requiredLengthSeconds = getBreakLengthSeconds();
  const requiredDurationMs = requiredLengthSeconds * 1000;
  const halfRequiredDuration = requiredDurationMs / 2;

  if (breakDurationMs >= halfRequiredDuration) {
    markBreakCompleted(
      `Break completed [isLong=${currentBreakIsLong}] [duration=${Math.round(
        breakDurationMs / 1000,
      )}s] [required=${requiredLengthSeconds}s]`,
    );
  } else {
    log.info(
      `Break too short [isLong=${currentBreakIsLong}] [duration=${Math.round(
        breakDurationMs / 1000,
      )}s] [required=${requiredLengthSeconds}s]`,
    );
  }

  currentBreakStartTime = null;
}

function zeroPad(n: number) {
  const nStr = String(n);
  return nStr.length === 1 ? `0${nStr}` : nStr;
}

function getSecondsFromSettings(seconds: number): number {
  return seconds || 1; // can't be 0
}

function getIdleResetSeconds(): number {
  const settings: Settings = getSettings();
  return getSecondsFromSettings(settings.idleResetLengthSeconds);
}

function getBreakSeconds(): number {
  const settings: Settings = getSettings();
  return getSecondsFromSettings(settings.breakFrequencySeconds);
}

function createIdleNotification() {
  const settings: Settings = getSettings();

  if (!settings.idleResetEnabled || idleStart === null) {
    return;
  }

  let idleSeconds = Number(((+new Date() - +idleStart) / 1000).toFixed(0));
  let idleMinutes = 0;
  let idleHours = 0;

  if (idleSeconds > 60) {
    idleMinutes = Math.floor(idleSeconds / 60);
    idleSeconds -= idleMinutes * 60;
  }

  if (idleMinutes > 60) {
    idleHours = Math.floor(idleMinutes / 60);
    idleMinutes -= idleHours * 60;
  }

  if (settings.idleResetNotification) {
    showNotification(
      "Break automatically detected",
      `Away for ${zeroPad(idleHours)}:${zeroPad(idleMinutes)}:${zeroPad(
        idleSeconds,
      )}`,
    );
  }
}

export function scheduleNextBreak(isPostpone = false): void {
  const settings: Settings = getSettings();

  if (idleStart) {
    const idleDurationSeconds = (+new Date() - +idleStart) / 1000;
    createIdleNotification();
    idleStart = null;
    postponedCount = 0;

    if (
      settings.longBreaksEnabled &&
      idleDurationSeconds >= settings.longBreakLengthSeconds
    ) {
      completedShortBreaks = 0;
    }

    resetTimeSinceLastBreak("Break auto-detected via idle reset");
  }

  const seconds = isPostpone
    ? settings.postponeLengthSeconds
    : settings.breakFrequencySeconds;

  breakTime = moment().add(seconds, "seconds");

  log.info(
    `Scheduling next break [isPostpone=${isPostpone}] [seconds=${seconds}] [postponeLength=${settings.postponeLengthSeconds}] [frequency=${settings.breakFrequencySeconds}] [scheduledFor=${breakTime.format("HH:mm:ss")}]`,
  );

  buildTray();
}

export function endPopupBreak(): void {
  if (currentBreakStartTime) {
    const breakDurationMs = Date.now() - currentBreakStartTime.getTime();
    completeBreakTracking(breakDurationMs);
  }

  log.info("Break ended");
  const existingBreakTime = breakTime;
  const now = moment();
  havingBreak = false;
  startedFromTray = false;
  currentBreakIsLong = false;

  // If there's no future break scheduled, create a normal break
  if (!existingBreakTime || existingBreakTime <= now) {
    postponedCount = 0;
    breakTime = null;
    scheduleNextBreak();
  }
  // If there's already a future break scheduled (from snooze/skip), keep it

  buildTray();
}

export function getAllowPostpone(): boolean {
  const settings = getSettings();
  return !settings.postponeLimit || postponedCount < settings.postponeLimit;
}

export function postponeBreak(action = "snoozed"): void {
  postponedCount++;
  havingBreak = false;
  currentBreakIsLong = false;
  log.info(`Break ${action} [count=${postponedCount}]`);

  if (action === "skipped") {
    log.info("Creating break with normal frequency");
    scheduleNextBreak();
  } else {
    log.info("Creating break with postpone length");
    scheduleNextBreak(true);
  }
}

function doBreak(forceLongBreak = false): void {
  havingBreak = true;
  currentBreakIsLong = forceLongBreak || isNextBreakLong();

  const settings: Settings = getSettings();
  log.info(
    `Break started [type=${settings.notificationType}] [isLong=${currentBreakIsLong}]`,
  );

  if (
    settings.notificationType === NotificationType.Notification ||
    settings.immediatelyStartBreaks ||
    startedFromTray
  ) {
    startBreakTracking();
  }

  if (settings.notificationType === NotificationType.Notification) {
    const title = currentBreakIsLong
      ? settings.longBreakTitle || "Time for a long break!"
      : settings.breakTitle || "Time for a break!";
    const message = currentBreakIsLong
      ? settings.longBreakMessage
      : settings.breakMessage;

    showNotification(title, stripHtml(message));
    if (settings.soundType !== SoundType.None) {
      sendIpc(
        IpcChannel.SoundStartPlay,
        settings.soundType,
        settings.breakSoundVolume,
      );
    }
    markBreakCompleted("Break completed [type=notification]");
    havingBreak = false;
    currentBreakIsLong = false;
    scheduleNextBreak();
  }

  if (settings.notificationType === NotificationType.Popup) {
    createBreakWindows();
  }

  buildTray();
}

function checkInWorkingHoursAt(
  now: moment.Moment,
  settings: Settings,
): boolean {
  if (!settings.workingHoursEnabled) {
    return true;
  }

  const currentMinutes = now.hours() * 60 + now.minutes();
  const dayOfWeek = now.day();

  const dayMap: { [key: number]: DayConfig["key"] } = {
    0: "workingHoursSunday",
    1: "workingHoursMonday",
    2: "workingHoursTuesday",
    3: "workingHoursWednesday",
    4: "workingHoursThursday",
    5: "workingHoursFriday",
    6: "workingHoursSaturday",
  };

  const todaySettings = settings[dayMap[dayOfWeek]];

  if (!todaySettings.enabled) {
    return false;
  }

  return todaySettings.ranges.some(
    (range) =>
      currentMinutes >= range.fromMinutes && currentMinutes <= range.toMinutes,
  );
}

export function checkInWorkingHours(): boolean {
  return checkInWorkingHoursAt(moment(), getSettings());
}

enum IdleState {
  Active = "active",
  Idle = "idle",
  Locked = "locked",
  Unknown = "unknown",
}

export function checkIdle(): boolean {
  const settings: Settings = getSettings();

  const state: IdleState = powerMonitor.getSystemIdleState(
    getIdleResetSeconds(),
  ) as IdleState;

  if (state === IdleState.Locked) {
    if (!lockStart) {
      lockStart = new Date();
      return false;
    } else {
      const lockSeconds = Number(
        ((+new Date() - +lockStart) / 1000).toFixed(0),
      );
      return lockSeconds > getIdleResetSeconds();
    }
  }

  lockStart = null;

  if (!settings.idleResetEnabled) {
    return false;
  }

  return state === IdleState.Idle;
}

export function isHavingBreak(): boolean {
  return havingBreak;
}

function checkShouldHaveBreak(): boolean {
  const settings: Settings = getSettings();
  const inWorkingHours = checkInWorkingHours();
  const idle = checkIdle();

  return !havingBreak && settings.breaksEnabled && inWorkingHours && !idle;
}

function checkBreak(): void {
  const now = moment();

  if (breakTime !== null && now > breakTime) {
    doBreak();
  }
}

export function startBreakNow(forceLongBreak = false): void {
  startedFromTray = true;
  breakTime = moment();
  doBreak(forceLongBreak);
}

export function wasStartedFromTray(): boolean {
  return startedFromTray;
}

function tick(): void {
  try {
    const settings = getSettings();
    const now = moment();
    const inWorkingHours = checkInWorkingHoursAt(now, settings);
    const wasInWorkingHours = lastTick
      ? checkInWorkingHoursAt(moment(lastTick), settings)
      : inWorkingHours;

    if (!wasInWorkingHours && inWorkingHours) {
      completedShortBreaks = 0;
      resetTimeSinceLastBreak("Reset time since last break [working-hours]");
    }

    const shouldHaveBreak = checkShouldHaveBreak();

    // This can happen if the computer is put to sleep. In this case, we want
    // to skip the break if the time the computer was unresponsive was greater
    // than the idle reset.
    const secondsSinceLastTick = lastTick
      ? Math.abs(+new Date() - +lastTick) / 1000
      : 0;
    const breakSeconds = getBreakSeconds();
    const lockSeconds = lockStart && Math.abs(+new Date() - +lockStart) / 1000;

    if (secondsSinceLastTick > breakSeconds) {
      // The computer has been slept for longer than the break period. In this
      // case, it's not particularly helpful to show an idle reset
      // notification, so just reset the break
      lockStart = null;
      breakTime = null;
      completedShortBreaks = 0;
      resetTimeSinceLastBreak("Break auto-detected via system suspension");
    } else if (
      lockStart &&
      lockSeconds !== null &&
      lockSeconds > breakSeconds
    ) {
      // The computer has been locked for longer than the break period. In this
      // case, it's not particularly helpful to show an idle reset
      // notification, so unset idle start
      idleStart = null;
      lockStart = null;
    } else if (secondsSinceLastTick > getIdleResetSeconds()) {
      //  If idleStart exists, it means we were idle before the computer slept.
      //  If it doesn't exist, count the computer going unresponsive as the
      //  start of the idle period.
      if (!idleStart) {
        lockStart = null;
        idleStart = lastTick;
      }
      scheduleNextBreak();
    }

    if (!shouldHaveBreak && !havingBreak && breakTime) {
      if (checkIdle()) {
        const idleResetSeconds = getIdleResetSeconds();
        // Calculate when idle actually started by subtracting idle duration
        idleStart = new Date(Date.now() - idleResetSeconds * 1000);
      }
      breakTime = null;
      buildTray();
      return;
    }

    if (shouldHaveBreak && !breakTime) {
      scheduleNextBreak();
      return;
    }

    if (shouldHaveBreak) {
      checkBreak();
    }
  } finally {
    lastTick = new Date();
  }
}

let tickInterval: NodeJS.Timeout;

export function initBreaks(systemIdleMonitor?: SystemIdleMonitor): void {
  powerMonitor = systemIdleMonitor ?? require("electron").powerMonitor;

  const settings: Settings = getSettings();

  if (!settings.longBreaksEnabled) {
    completedShortBreaks = 0;
  } else {
    completedShortBreaks = Math.min(
      completedShortBreaks,
      getNormalizedLongBreakInterval(settings) - 1,
    );
  }

  if (settings.breaksEnabled) {
    scheduleNextBreak();
  }

  if (tickInterval) {
    clearInterval(tickInterval);
  }

  tickInterval = setInterval(tick, 1000);
}
