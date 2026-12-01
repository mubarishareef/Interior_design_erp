import { handleApi } from '@/server/api-host';

// Every /api/* request (all 129 original routes and the original 404 behaviour) goes through the original API, unchanged.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export const GET = handleApi;
export const HEAD = handleApi;
export const POST = handleApi;
export const PUT = handleApi;
export const PATCH = handleApi;
export const DELETE = handleApi;
export const OPTIONS = handleApi;
