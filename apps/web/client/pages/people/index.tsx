import type { RouteObject } from 'react-router-dom';
import { Guard } from '../../ui/Guard';
import { EmployeeDetail } from './EmployeeDetail';
import { Employees } from './Employees';
import { Payroll } from './Payroll';
import { PayrollRun } from './PayrollRun';

export const routes: RouteObject[] = [
  { path: 'employees', element: <Guard perm="payroll.access"><Employees /></Guard> },
  { path: 'employees/:id', element: <Guard perm="payroll.access"><EmployeeDetail /></Guard> },
  { path: 'payroll', element: <Guard perm="payroll.access"><Payroll /></Guard> },
  { path: 'payroll/:id', element: <Guard perm="payroll.access"><PayrollRun /></Guard> },
];
