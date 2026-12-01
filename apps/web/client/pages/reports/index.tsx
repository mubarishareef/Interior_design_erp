import type { RouteObject } from 'react-router-dom';
import { Guard } from '../../ui/Guard';
import { GroupReport } from './group';
import { ReportRouter, ReportsHub } from './hub';
import './area.css';

export const routes: RouteObject[] = [
  { path: '/reports', element: <Guard perm="reports.read"><ReportsHub /></Guard> },
  { path: '/reports/group', element: <Guard perm="reports.read"><GroupReport /></Guard> },
  // each report applies its own permission (payroll-summary needs payroll access, the rest need reports.read)
  { path: '/reports/:name', element: <ReportRouter /> },
];
