import {api} from './client';

export interface ModelProfile {
  id: string;
  label: string;
  endpoint: string;
  model: string;
  hasKey: boolean;
  enabled: boolean;
  contextWindow?: number | null;
}

export interface ModelProfiles {
  defaultId: string;
  profiles: ModelProfile[];
}

const path = '/settings/ai/profiles';
export const fetchModelProfiles = () => api.get<ModelProfiles>(path);
export const saveModelProfile = (profile: Omit<ModelProfile, 'hasKey' | 'id'> & {id?: string; apiKey?: string; clearKey?: boolean}) =>
  api.post<ModelProfiles>(path, profile);
export const setDefaultModel = (id: string) => api.put<ModelProfiles>(path + '/' + encodeURIComponent(id) + '/default', {});
export const testModelProfile = (id: string) => api.post<{model: string; latencyMs: number}>(path + '/' + encodeURIComponent(id) + '/test', {});
