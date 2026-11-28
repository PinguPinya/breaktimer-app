import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { NotificationType, Settings } from "../../../types/settings";
import SettingsCard from "./settings-card";
import TimeInput from "./time-input";

interface LongBreaksCardProps {
  settingsDraft: Settings;
  onDateChange: (fieldName: string, newVal: Date) => void;
  onLongBreakIntervalChange: (value: string) => void;
  onTextChange: (
    field: string,
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => void;
  onSwitchChange: (field: string, checked: boolean) => void;
}

const INTERVAL_OPTIONS = [2, 3, 4, 5, 6, 7, 8, 9, 10];

export default function LongBreaksCard({
  settingsDraft,
  onDateChange,
  onLongBreakIntervalChange,
  onTextChange,
  onSwitchChange,
}: LongBreaksCardProps) {
  const shortBreaksBeforeLong = Math.max(settingsDraft.longBreakInterval - 1, 1);
  const disabled =
    !settingsDraft.breaksEnabled || !settingsDraft.longBreaksEnabled;

  return (
    <SettingsCard
      title="Long Breaks"
      helperText={`Schedule a longer break after every ${settingsDraft.longBreakInterval} sessions (${shortBreaksBeforeLong} short ${shortBreaksBeforeLong === 1 ? "break" : "breaks"}, then 1 long break).`}
      toggle={{
        checked: settingsDraft.longBreaksEnabled,
        onCheckedChange: (checked) =>
          onSwitchChange("longBreaksEnabled", checked),
        disabled: !settingsDraft.breaksEnabled,
      }}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label className="text-sm font-medium">Sessions per cycle</Label>
            <Select
              value={settingsDraft.longBreakInterval.toString()}
              onValueChange={onLongBreakIntervalChange}
              disabled={disabled}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INTERVAL_OPTIONS.map((count) => (
                  <SelectItem key={count} value={count.toString()}>
                    {count} sessions ({count - 1} short &rarr; 1 long)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label className="text-sm font-medium">Length</Label>
            <TimeInput
              precision="seconds"
              value={settingsDraft.longBreakLengthSeconds}
              onChange={(seconds) => {
                const date = new Date();
                date.setHours(Math.floor(seconds / 3600));
                date.setMinutes(Math.floor((seconds % 3600) / 60));
                date.setSeconds(seconds % 60);
                onDateChange("longBreakLength", date);
              }}
              disabled={
                disabled ||
                settingsDraft.notificationType !== NotificationType.Popup
              }
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label className="text-sm font-medium">Title</Label>
          <Input
            id="long-break-title"
            className="text-sm"
            value={settingsDraft.longBreakTitle}
            onChange={onTextChange.bind(null, "longBreakTitle")}
            disabled={disabled}
          />
        </div>
        <div className="space-y-2">
          <Label className="text-sm font-medium">Message</Label>
          <Textarea
            id="long-break-message"
            className="text-sm resize-none"
            rows={3}
            value={settingsDraft.longBreakMessage}
            onChange={onTextChange.bind(null, "longBreakMessage")}
            disabled={disabled}
            placeholder="Enter your long break message..."
          />
        </div>
      </div>
    </SettingsCard>
  );
}
