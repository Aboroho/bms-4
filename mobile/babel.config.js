module.exports = function (api) {
  // api.env() configures caching keyed on BABEL_ENV/NODE_ENV itself.
  const isTest = api.env('test');
  return {
    presets: [
      // NativeWind's JSX transform injects interop references into every
      // module — including jest.mock factories — so tests use plain Expo.
      isTest ? 'babel-preset-expo' : ['babel-preset-expo', { jsxImportSource: 'nativewind' }],
      ...(isTest ? [] : ['nativewind/babel']),
    ],
  };
};
