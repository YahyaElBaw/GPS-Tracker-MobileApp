export type Role = 'admin' | 'agent' | 'customer';
export type CarStatus = 'moving' | 'idle' | 'offline';

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: Role;
}

export interface CarPosition {
  carId: string;
  lat: number;
  lng: number;
  speed: number;
  heading: number;
  ignition: boolean;
  timestamp: string;
  receivedAt: string;
  provider?: string;
  imei?: string;
}

export interface CarWithLiveState {
  id: string;
  plate: string;
  brand: string;
  model: string;
  year?: number;
  color?: string;
  trackerId: string;
  fuelLevel?: number;
  gpsImei?: string;
  gpsProvider?: string;
  position: CarPosition | null;
  status: CarStatus;
}
