import type { JestNativeMatchers } from "@testing-library/react-native/matchers";

// Jest 30.5 exports its matcher interface from expect. React Native Testing
// Library still augments @jest/expect, which now re-exports that interface.
declare module "expect" {
  interface Matchers<R extends void | Promise<void>, T = unknown>
    extends JestNativeMatchers<R> {}
}
