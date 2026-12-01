// The sidebar agent (lane ui-ask, track S7): the Ask dock that answers and customises.
export {
  createSidebarAgent,
  type SidebarAgent as SidebarAgentController,
  type SidebarDeps,
} from './controller';
export { sidebarCommands } from './commands';
export { fakeBlockWriter, fakeCore, scriptedAgent } from './fakes';
export { SidebarAgent } from './SidebarAgent';
export { SidebarAgentHost } from './SidebarAgentHost';
export type * from './ports';
