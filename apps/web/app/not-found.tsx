'use client';
// The original App.tsx NotFound route ('*'), same markup; rendered inside the original Shell like any other page.
import { Empty, LinkButton } from '../client/ui/kit';

export default function NotFound() {
  return <div className="page"><Empty title="Page not found" action={<LinkButton to="/">Back to the dashboard</LinkButton>}>That address does not exist.</Empty></div>;
}
