import type { ReactElement } from 'react';
import type { RouteObject } from 'react-router-dom';
import { Guard } from '../../ui/Guard';
import { Accounts } from './Accounts';
import { JournalList, JournalNew, JournalView } from './Journals';
import { ProjectDetail, ProjectList } from './Projects';
import { TaxCodes } from './TaxCodes';
import './area.css';

const g = (perm: string, el: ReactElement) => <Guard perm={perm}>{el}</Guard>;

export const routes: RouteObject[] = [
  { path: '/journals', element: g('reports.read', <JournalList />) },
  { path: '/journals/new', element: g('journal.post', <JournalNew />) },
  { path: '/journals/:id', element: g('reports.read', <JournalView />) },
  { path: '/accounts', element: g('masters.read', <Accounts />) },
  { path: '/tax-codes', element: g('masters.read', <TaxCodes />) },
  { path: '/projects', element: g('masters.read', <ProjectList />) },
  { path: '/projects/:id', element: g('masters.read', <ProjectDetail />) },
];
