import { WorkspaceShell } from "@/components/app-shell";
import { DeliverySchedule } from "@/components/delivery-workspace";

export default function SchedulePage() {
  return <WorkspaceShell active="/schedule" title="交付排程"><DeliverySchedule /></WorkspaceShell>;
}
