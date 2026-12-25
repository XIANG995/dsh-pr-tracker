import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, EMPTY_SNAPSHOT, errorMessage, mergeSnapshot, type ApiData, type Pr, type Snapshot, type Translate } from '../api.js';
import { detailKey, STATE_KEY } from './keys.js';

export function useApplySnapshot() {
  const queryClient = useQueryClient();
  return (next: Partial<Snapshot> | null | undefined) => {
    if (!next) return;
    queryClient.setQueryData<Snapshot>(STATE_KEY, old => (old ? mergeSnapshot(old, next) : mergeSnapshot(EMPTY_SNAPSHOT, next)));
  };
}

export function useActionRunner(setBusy: (value: string) => void, setError: (value: string) => void, setNotice: (value: string) => void) {
  const applySnapshot = useApplySnapshot();
  return async (label: string, request: () => Promise<ApiData>, onResponse: (data: ApiData) => void | Promise<void>, fallbackError: string) => {
    setBusy(label);
    setError('');
    setNotice('');
    try {
      const data = await request();
      if (data.state) applySnapshot(data.state);
      await onResponse(data);
      if (!data.ok) setError(data.error || fallbackError);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  };
}

export function useTrackerStateQuery(t: Translate) {
  return useQuery<Snapshot>({
    queryKey: STATE_KEY,
    queryFn: async () => {
      const data = await apiRequest('/state', { method: 'GET' });
      if (!data.ok) throw new Error(data.error || t('error.load'));
      const state = data.state || EMPTY_SNAPSHOT;
      return {
        prs: Array.isArray(state.prs) ? state.prs : [],
        authError: state.authError || '',
        updatedAt: state.updatedAt || '',
        configured: typeof state.configured === 'boolean' ? state.configured : null
      };
    },
    refetchInterval: 15000,
    refetchIntervalInBackground: true,
    retry: false,
    refetchOnWindowFocus: false
  });
}

export function useTrackerMutations() {
  const addMutation = useMutation({ mutationFn: (input: string) => apiRequest('/add', { method: 'POST', body: JSON.stringify({ input }) }) });
  const refreshMutation = useMutation({ mutationFn: () => apiRequest('/refresh', { method: 'POST', body: JSON.stringify({}) }) });
  const deleteMutation = useMutation({ mutationFn: (key: string) => apiRequest('/delete', { method: 'POST', body: JSON.stringify({ key }) }) });
  return { addMutation, refreshMutation, deleteMutation };
}

export function useDetailQuery(t: Translate, selectedKey: string) {
  return useQuery<Pr>({
    queryKey: detailKey(selectedKey),
    queryFn: async () => {
      const data = await apiRequest(`/pr?key=${encodeURIComponent(selectedKey)}`, { method: 'GET' });
      if (!data.ok || !data.pr) throw new Error(data.error || t('error.loadDetail'));
      return data.pr;
    },
    enabled: Boolean(selectedKey),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchIntervalInBackground: true,
    refetchInterval: query => (query.state.data?.analysis?.status === 'running' ? 3000 : false)
  });
}

export function useDetailMutations(selectedKey: string) {
  const refreshMutation = useMutation({ mutationFn: () => apiRequest('/refresh', { method: 'POST', body: JSON.stringify({ key: selectedKey }) }) });
  const pullMutation = useMutation({ mutationFn: () => apiRequest('/pull', { method: 'POST', body: JSON.stringify({ key: selectedKey }) }) });
  const decisionMutation = useMutation({
    mutationFn: (vars: { commentId: string | number; decision: string }) =>
      apiRequest('/decision', { method: 'POST', body: JSON.stringify({ key: selectedKey, commentId: vars.commentId, decision: vars.decision }) })
  });
  const analyzeMutation = useMutation({ mutationFn: () => apiRequest('/analyze', { method: 'POST', body: JSON.stringify({ key: selectedKey }) }) });
  const fixMutation = useMutation({
    mutationFn: (commentIds: (string | number)[]) => apiRequest('/fix', { method: 'POST', body: JSON.stringify({ key: selectedKey, commentIds }) })
  });
  return { refreshMutation, pullMutation, decisionMutation, analyzeMutation, fixMutation };
}
