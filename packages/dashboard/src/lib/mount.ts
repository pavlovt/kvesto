import { mount, unmount } from "svelte";
import Dashboard, { type DashboardProps } from "./Dashboard.svelte";
import SharedReport, { type SharedReportProps } from "./SharedReport.svelte";

export interface MountedDashboard {
  destroy(): void;
}

/** Render the results dashboard into a DOM element, for apps that don't use Svelte themselves. */
export function mountDashboard(target: Element, props: DashboardProps): MountedDashboard {
  const app = mount(Dashboard, { target, props });
  return { destroy: () => void unmount(app) };
}

/** Render a shared report (M61) into a DOM element: the page behind a report link needs only this and the token. */
export function mountSharedReport(target: Element, props: SharedReportProps): MountedDashboard {
  const app = mount(SharedReport, { target, props });
  return { destroy: () => void unmount(app) };
}
