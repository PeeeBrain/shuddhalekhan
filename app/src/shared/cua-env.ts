export function cuaEnvironment(home: string) {
  return {
    HOME: home, CUA_DRIVER_TELEMETRY_HOME: home, CUA_DRIVER_HOME: home, CUA_HOME: home, CUA_DRIVER_RS_HOME: home,
    CUA_TELEMETRY: '0', DO_NOT_TRACK: '1', CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
    CUA_TELEMETRY_ENABLED: 'false', CUA_DRIVER_RS_UPDATE_CHECK: 'false',
    CUA_DRIVER_DISABLE_RUN_SCRIPT: '1',
  };
}
