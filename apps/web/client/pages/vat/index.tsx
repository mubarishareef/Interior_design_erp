import type { RouteObject } from 'react-router-dom';
import { Guard } from '../../ui/Guard';
import { VatPayment } from './VatPayment';

export const routes: RouteObject[] = [{ path: 'vat-payment', element: <Guard perm="reports.read"><VatPayment /></Guard> }];
