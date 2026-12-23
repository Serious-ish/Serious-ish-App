/* global jest */
// Reanimated stand-in for unit tests. Reanimated 4's own mock and Jest build load its browser
// code (DOM, matchMedia, react-native-web), which this app does not have. Animations here jump
// to their end value, so snapshots show the resting state. Tests spy on useReducedMotion to
// turn reduced motion on. Add a function here when a component starts using one.
jest.mock('react-native-reanimated', () => {
  const { useRef } = require('react');
  const { View } = require('react-native');
  const end = (to, _config, done) => {
    done?.(true);
    return to;
  };
  const builder = { duration: () => builder };
  return {
    __esModule: true,
    default: { View, createAnimatedComponent: (c) => c },
    useSharedValue: (initial) => {
      const ref = useRef(null);
      if (!ref.current) {
        const sv = { value: initial, get: () => sv.value, set: (v) => (sv.value = v) };
        ref.current = sv;
      }
      return ref.current;
    },
    useAnimatedStyle: (style) => style(),
    useReducedMotion: () => false,
    withTiming: end,
    withSpring: end,
    withRepeat: (animation) => animation,
    withSequence: (...steps) => steps.at(-1),
    cancelAnimation: () => {},
    interpolateColor: (value, input, output) =>
      value >= input[input.length - 1] ? output.at(-1) : output[0],
    interpolate: (value, input, output) =>
      value >= input[input.length - 1] ? output.at(-1) : output[0],
    runOnJS: (fn) => fn,
    Easing: { out: (f) => f, quad: (t) => t, bezier: () => (t) => t },
    FadeIn: builder,
    FadeInDown: builder,
    FadeInUp: builder,
    FadeOut: builder,
    FadeOutDown: builder,
    FadeOutUp: builder,
    ZoomIn: builder,
  };
});

// Gesture Handler runs without Reanimated in tests: the gesture logic does not need it, and the
// tests never drive real gestures. Registered by real path (pnpm links the package), for both
// the source and the compiled copy, as Gesture Handler's own Jest setup does.
const gestureHandler = require('path').dirname(
  require.resolve('react-native-gesture-handler/package.json'),
);
for (const file of [
  'src/handlers/gestures/reanimatedWrapper.ts',
  'lib/module/handlers/gestures/reanimatedWrapper.js',
]) {
  jest.doMock(`${gestureHandler}/${file}`, () => ({ Reanimated: undefined, Worklets: undefined }));
}

// expo-blur: snapshots show the blur settings, not the native view ref that Android blurs from.
jest.mock('expo-blur', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    BlurView: ({ blurTarget: _target, ...props }) => createElement(View, props),
    BlurTargetView: (props) => createElement(View, props),
  };
});

// react-native-maps is native only. A plain view stands in; tests move the map by calling its
// onRegionChangeComplete handler.
jest.mock('react-native-maps', () => {
  const { createElement } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { __esModule: true, default: (props) => createElement(View, { testID: 'map', ...props }) };
});

// expo-location: tests set what the permission prompt and the position return.
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
}));

// expo-file-system, over a map of file contents by address. Tests set what an upload replies.
jest.mock('expo-file-system', () => {
  const files = new Map();
  class Entry {
    constructor(...parts) {
      this.uri = parts.map((p) => p.uri ?? p).join('/');
    }
    get exists() {
      return [...files.keys()].some((uri) => uri === this.uri || uri.startsWith(`${this.uri}/`));
    }
    delete() {
      for (const uri of [...files.keys()]) {
        if (uri === this.uri || uri.startsWith(`${this.uri}/`)) files.delete(uri);
      }
    }
  }
  class File extends Entry {
    async bytes() {
      if (!files.has(this.uri)) throw new Error('No such file');
      return files.get(this.uri);
    }
    async write(bytes) {
      files.set(this.uri, bytes);
    }
  }
  File.prototype.upload = jest.fn();
  class Directory extends Entry {
    create() {}
  }
  return { File, Directory, Paths: { cache: { uri: 'file:///cache' } } };
});

// The phone's photo picker and image encoder: tests set what each returns.
jest.mock('expo-image-picker', () => ({
  getCameraPermissionsAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));
jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: { manipulate: jest.fn() },
}));

// react-native-purchases (RevenueCat) is native only. Tests set what each call returns; the error
// codes are RevenueCat's own.
jest.mock('react-native-purchases', () => ({
  __esModule: true,
  default: {
    configure: jest.fn(),
    isConfigured: jest.fn(async () => false),
    isAnonymous: jest.fn(async () => false),
    logIn: jest.fn(async () => ({ created: false })),
    logOut: jest.fn(async () => ({})),
    getOfferings: jest.fn(async () => ({ current: null, all: {} })),
    purchasePackage: jest.fn(),
    restorePurchases: jest.fn(async () => ({})),
    getCustomerInfo: jest.fn(async () => ({ entitlements: { active: {} } })),
  },
  PURCHASES_ERROR_CODE: {
    PURCHASE_CANCELLED_ERROR: '1',
    STORE_PROBLEM_ERROR: '2',
    PAYMENT_PENDING_ERROR: '20',
  },
}));
