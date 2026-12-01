import type { RouteObject } from 'react-router-dom';
import { Settings } from './Settings';

// Every signed-in user can open Settings ("My account"); the other tabs appear only with the matching permission.
export const routes: RouteObject[] = [{ path: 'settings', element: <Settings /> }];
