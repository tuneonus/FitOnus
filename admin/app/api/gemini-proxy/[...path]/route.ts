import type { NextRequest } from 'next/server';
import { forwardGeminiProxyRequest } from '@/lib/gemini-proxy';

export const dynamic = 'force-dynamic';

type ProxyRouteContext = { params: Promise<{ path: string[] }> };

async function handleProxy(request: NextRequest, context: ProxyRouteContext): Promise<Response> {
  const { path } = await context.params;
  return forwardGeminiProxyRequest(request, path);
}

export async function GET(request: NextRequest, context: ProxyRouteContext): Promise<Response> {
  return handleProxy(request, context);
}

export async function HEAD(request: NextRequest, context: ProxyRouteContext): Promise<Response> {
  return handleProxy(request, context);
}

export async function POST(request: NextRequest, context: ProxyRouteContext): Promise<Response> {
  return handleProxy(request, context);
}

export async function PUT(request: NextRequest, context: ProxyRouteContext): Promise<Response> {
  return handleProxy(request, context);
}

export async function PATCH(request: NextRequest, context: ProxyRouteContext): Promise<Response> {
  return handleProxy(request, context);
}

export async function DELETE(request: NextRequest, context: ProxyRouteContext): Promise<Response> {
  return handleProxy(request, context);
}
