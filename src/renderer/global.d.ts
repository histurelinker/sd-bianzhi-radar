import type { RadarBridgeApi } from '../preload/index';

declare global {
  interface Window {
    radarApi: RadarBridgeApi;
  }
}
export {};
