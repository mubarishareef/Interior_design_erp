import type { RouteObject } from 'react-router-dom';
import { Guard } from '../../ui/Guard';
import { VehicleDetail } from './VehicleDetail';
import { Vehicles } from './Vehicles';

export const routes: RouteObject[] = [
  { path: 'vehicles', element: <Guard perm="vehicles.read"><Vehicles /></Guard> },
  { path: 'vehicles/:id', element: <Guard perm="vehicles.read"><VehicleDetail /></Guard> },
];
