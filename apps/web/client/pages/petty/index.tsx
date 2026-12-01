import type { RouteObject } from 'react-router-dom';
import { Guard } from '../../ui/Guard';
import { PettyCash } from './PettyCash';
import { PettyFund } from './PettyFund';

export const routes: RouteObject[] = [
  { path: 'petty-cash', element: <Guard perm="purchases.read"><PettyCash /></Guard> },
  { path: 'petty-cash/:id', element: <Guard perm="purchases.read"><PettyFund /></Guard> },
];
