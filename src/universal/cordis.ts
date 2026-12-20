import { Context, type Component, type Hook } from 'cordis'

/**
 * The listeners of event `name`, in dispatch order, each with the context that registered it. cordis keeps its
 * listener registry private and lists no event's listeners any other way.
 */
export function hooksOf(ctx: Context, name: string): Hook[] {
  const hooks = (ctx[Context.events] as unknown as { _hooks: Record<string, Hook[] | undefined> })._hooks
  return hooks[name] ?? []
}

/** Unloads every fiber `component` runs as, and waits until their teardown is over. */
export async function unload(ctx: Context, component: Component): Promise<void> {
  await Promise.all([...ctx[Context.components].get(component)?.fibers ?? []].map(fiber => fiber.dispose()))
}
