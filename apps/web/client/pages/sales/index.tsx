import type { RouteObject } from 'react-router-dom';
import { Guard } from '../../ui/Guard';
import { CustomerView, CustomersList } from './Customers';
import { ReceiptNew, ReceiptView, ReceiptsList } from './Receipts';
import { SalesEditor } from './SalesEditor';
import { SalesList } from './SalesList';
import { SalesView } from './SalesView';

export const routes: RouteObject[] = [
  { path: 'sales', element: <Guard perm="sales.read"><SalesList kind="TAX_INVOICE" /></Guard> },
  { path: 'proformas', element: <Guard perm="sales.read"><SalesList kind="PROFORMA" /></Guard> },
  { path: 'credit-notes', element: <Guard perm="sales.read"><SalesList kind="CREDIT_NOTE" /></Guard> },
  { path: 'sales/new', element: <Guard perm="sales.create"><SalesEditor /></Guard> },
  { path: 'sales/:id', element: <Guard perm="sales.read"><SalesView /></Guard> },
  { path: 'sales/:id/edit', element: <Guard perm="sales.create"><SalesEditor /></Guard> },
  { path: 'receipts', element: <Guard perm="sales.read"><ReceiptsList /></Guard> },
  { path: 'receipts/new', element: <Guard perm="settle.create"><ReceiptNew /></Guard> },
  { path: 'receipts/:id', element: <Guard perm="sales.read"><ReceiptView /></Guard> },
  { path: 'customers', element: <Guard perm="sales.read"><CustomersList /></Guard> },
  { path: 'customers/:id', element: <Guard perm="sales.read"><CustomerView /></Guard> },
];
