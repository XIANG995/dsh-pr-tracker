import React, { createElement, type ComponentType, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GitPullRequest, type LucideProps } from 'lucide-react';
import { uiMessages } from './ui/messages';
import { TrackerPanel } from './ui/views';
import type { ModelCatalog, Translate } from './ui/api';
import styles from './ui/styles.css?inline';

export const NS = 'dsh-pr-tracker';
export const inject = ['slots', 'locale', 'uiWorkspace', 'remote', 'remote.models'];

interface TranslateService {
  register(namespace: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): unknown;
  bind(namespace: string): Translate;
}
interface SlotsService {
  inject(name: string, callback: () => unknown): unknown;
  register(meta: Record<string, unknown>, component: unknown): unknown;
}
interface ModelCatalogResponse {
  ok?: boolean;
  value?: ModelCatalog;
  error?: { code?: string; message?: string };
}
interface DshContext {
  effect(callback: () => unknown, label?: string): unknown;
  locale: TranslateService;
  slots: SlotsService;
  uiWorkspace: { openSession(id: string): unknown };
  remote: { models: { catalog(): Promise<ModelCatalogResponse> } };
}

interface MainPanelProps {
  t?: Translate;
  openSession?: (id: string) => void;
  loadModelCatalog?: () => Promise<ModelCatalog>;
}

function TrackerIcon({ size = 16, strokeWidth = 1.8, ...props }: LucideProps) {
  return createElement(GitPullRequest, { ...props, size, strokeWidth });
}

function withQueryClient(queryClient: QueryClient): ComponentType<MainPanelProps> {
  return function MainPanel(props: MainPanelProps): ReactNode {
    return createElement(QueryClientProvider, { client: queryClient }, createElement(TrackerPanel, props));
  };
}

export function apply(ctx: DshContext) {
  ctx.effect(() => {
    const style = document.createElement('style');
    style.setAttribute('data-dsh-pr-tracker', 'styles');
    style.textContent = styles;
    document.head.appendChild(style);
    return () => {
      style.remove();
    };
  }, 'dsh-pr-tracker: styles');

  ctx.effect(() => ctx.locale.register(NS, { zh: uiMessages.zh, en: uiMessages.en }), 'dsh-pr-tracker: locale');

  const t = ctx.locale.bind(NS);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });

  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: 'pr-tracker',
            order: 30,
            locale: NS,
            label: () => t('panel')
          },
          TrackerIcon
        )
      ),
    'dsh-pr-tracker: sidebar entry'
  );

  ctx.effect(
    () =>
      ctx.slots.inject('main', () =>
        ctx.slots.register(
          {
            name: 'main',
            key: 'pr-tracker',
            locale: NS,
            inject: () => ({
              t,
              openSession: (id: string) => ctx.uiWorkspace.openSession(id),
              loadModelCatalog: async () => {
                const response = await ctx.remote.models.catalog();
                if (!response || !response.ok) {
                  throw new Error(`${response?.error?.code || 'model-catalog'}: ${response?.error?.message || 'model catalog unavailable'}`);
                }
                return response.value;
              }
            })
          },
          withQueryClient(queryClient)
        )
      ),
    'dsh-pr-tracker: main panel'
  );

  ctx.effect(
    () => () => {
      queryClient.clear();
    },
    'dsh-pr-tracker: query cache'
  );
}
