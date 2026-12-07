// The sidebar agent (lane ui-ask, track S7): the Ask dock that answers and customises.
export {
  createSidebarAgent,
  type SidebarAgent as SidebarAgentController,
  type SidebarDeps,
} from './controller';
export {
  bridgeRunner,
  bridgeWriter,
  refusingCore,
  IRREVERSIBLE_NOT_YET,
  PANELS_NOT_YET,
  type AgentClient,
} from './bridge';
export { sidebarCommands } from './commands';
export { fakeBlockWriter, fakeCore, scriptedAgent } from './fakes';
export { SidebarAgent } from './SidebarAgent';
export { SidebarAgentHost } from './SidebarAgentHost';
export { SidebarDockHost, type SidebarDockHostProps } from './SidebarDockHost';
export type * from './ports';
