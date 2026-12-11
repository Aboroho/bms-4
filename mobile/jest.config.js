module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/src/__tests__/setup.ts'],
  moduleNameMapper: {
    '\\.css$': '<rootDir>/src/__tests__/mocks/css.ts',
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  transform: {
    '\\.mjs$': 'babel-jest',
    '\\.[jt]sx?$': 'babel-jest',
    '^.+\\.(bmp|gif|jpg|jpeg|mp4|png|psd|svg|webp|xml|m4v|mov|mp4|mpeg|mpg|webm|aac|aiff|caf|m4a|mp3|html|pdf|yaml|yml|otf|ttf|zip|heic|avif)$':
      '<rootDir>/node_modules/jest-expo/src/preset/assetFileTransformer.js',
  },
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|native-base|react-native-svg|@shopify/flash-list|lucide-react-native|nativewind|@tanstack/.*))',
  ],
  testMatch: ['<rootDir>/src/__tests__/**/*.test.{ts,tsx}'],
  clearMocks: true,
};
