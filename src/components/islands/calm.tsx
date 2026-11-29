import type { ComponentType } from 'react';
import { MotionConfig } from 'motion/react';
import { reduced } from '../../scripts/motion';

/** Makes an island follow the app's motion setting: with reduced motion, things fade but do not move. */
export function calm<P extends object>(Island: ComponentType<P>) {
  return function Calm(props: P) {
    const still = typeof document !== 'undefined' && reduced();
    return (
      <MotionConfig reducedMotion={still ? 'always' : 'never'}>
        <Island {...props} />
      </MotionConfig>
    );
  };
}
