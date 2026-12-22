import type { ComponentProps } from "react";
import { Html } from "@react-three/drei";
import { useThree } from "@react-three/fiber";

/**
 * A DOM label in the scene (drei's <Html>), mounted once the canvas has its event target. <Html> attaches to that
 * target; mounted before it exists, it builds itself a second time when it arrives, and the first label of the
 * scene (the boss's name) lost its content and logged an error when it was removed.
 */
export default function Label(props: ComponentProps<typeof Html>) {
  const ready = useThree((s) => !!s.events.connected);
  return ready ? <Html {...props} /> : null;
}
