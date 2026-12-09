module.exports = {
  preset: '@react-native/jest-preset',
  // 音频资源 require 字面量在 Jest 下不能被解析为 JS 模块，映射到桩文件即可。
  moduleNameMapper: {
    '\\.(mp3|wav|m4a)$': '<rootDir>/__mocks__/fileMock.js',
  },
};
