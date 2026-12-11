module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  testMatch: ['<rootDir>/test/**/*.test.ts'],
  globals: {
    __ATTENDANCE_DASHBOARD_URL__: require('./attendance.example.json').dashboardUrl
  }
};
