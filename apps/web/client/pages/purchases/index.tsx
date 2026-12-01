import type { ReactElement } from 'react';
import type { RouteObject } from 'react-router-dom';
import { Guard } from '../../ui/Guard';
import { PaymentDetail, PaymentList, PaymentNew } from './Payments';
import { PurchaseEditor } from './PurchaseEditor';
import { PurchaseList } from './PurchaseList';
import { PurchaseView } from './PurchaseView';
import { SupplierDetail, SupplierList } from './Suppliers';
import './area.css';

const read = (el: ReactElement) => <Guard perm="purchases.read">{el}</Guard>;
const write = (el: ReactElement) => <Guard perm="purchases.create">{el}</Guard>;
const pay = (el: ReactElement) => <Guard perm="settle.create">{el}</Guard>;

export const routes: RouteObject[] = [
  { path: '/purchases', element: read(<PurchaseList mode="bills" />) },
  { path: '/purchases/new', element: write(<PurchaseEditor />) },
  { path: '/purchases/:id', element: read(<PurchaseView />) },
  { path: '/purchases/:id/edit', element: write(<PurchaseEditor />) },
  { path: '/expenses', element: read(<PurchaseList mode="expenses" />) },
  { path: '/expenses/new', element: write(<PurchaseEditor forcedKind="EXPENSE" />) },
  { path: '/expenses/:id', element: read(<PurchaseView />) },
  { path: '/expenses/:id/edit', element: write(<PurchaseEditor />) },
  { path: '/payments', element: read(<PaymentList />) },
  { path: '/payments/new', element: pay(<PaymentNew />) },
  { path: '/payments/:id', element: read(<PaymentDetail />) },
  { path: '/suppliers', element: read(<SupplierList />) },
  { path: '/suppliers/:id', element: read(<SupplierDetail />) },
];

