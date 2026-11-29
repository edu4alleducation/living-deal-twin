import { WorkspaceShell } from "@/components/app-shell";
import { DeliverySchedule } from "@/components/delivery-workspace";

export default function SchedulePage() {
  return <WorkspaceShell active="/schedule"><DeliverySchedule /></WorkspaceShell>;
}
