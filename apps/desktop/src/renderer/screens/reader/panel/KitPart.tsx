/**
 * Mounts a Paper kit part (packages/contract/src/panels/kit.ts) inside React: the kit owns the element, React only
 * gives it a place and passes new props through `update`.
 */
import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import type { ButtonProps, KitHandle, PaperKit } from '@aplos/contract/panels/kit';

export const KitContext = createContext<PaperKit | null>(null);

interface PartProps<P> {
  readonly make: (kit: PaperKit, props: P) => KitHandle<P>;
  readonly props: P;
}

function KitPart<P>({ make, props }: PartProps<P>) {
  const kit = useContext(KitContext);
  const slot = useRef<HTMLSpanElement>(null);
  const handle = useRef<KitHandle<P> | null>(null);
  const latest = useRef(props);
  latest.current = props;
  useLayoutEffect(() => {
    if (!kit || !slot.current) return;
    const part = make(kit, latest.current);
    slot.current.append(part.element);
    handle.current = part;
    return () => {
      part.destroy();
      handle.current = null;
    };
  }, [kit, make]);
  useLayoutEffect(() => {
    handle.current?.update(props);
  });
  return <span ref={slot} className="aplos-reader-panel__part" />;
}

const makeButton = (kit: PaperKit, props: ButtonProps) => kit.button(props);

export function KitButton(props: ButtonProps) {
  return <KitPart make={makeButton} props={props} />;
}
