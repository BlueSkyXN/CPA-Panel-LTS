import i18n from 'i18next';
import { isMap } from 'yaml';
import { parseConfigDocument } from '@/utils/v8VisualProjection';
import { apiClient } from './client';
import { configRevision, configRevisionUnavailable } from './configRevision';

export interface ConfigYamlSnapshot {
  readonly supportsCompaction?: boolean;
  readonly supportsCodexVideo?: boolean;
  readonly supportsRawYaml?: boolean;
  readonly content: string;
  readonly generation: number;
  /** ETag of the v8 `/config.yaml` read; every save must send it as If-Match. */
  readonly revision: string;
}

const YAML_ACCEPT = 'application/yaml, text/yaml, text/plain';

function unsupportedConfigField(field: string, message: string) {
  return Object.assign(new Error(message), { details: { code: 'unsupported_config_field', field } });
}

function guardConnection(generation: number): void {
  if (!apiClient.isCurrentConnection(generation))
    throw new Error('Configuration connection changed');
}

export function assertV8ConfigMapping(content: unknown): asserts content is string {
  if (typeof content !== 'string') throw new Error('Invalid configuration response');
  let doc: ReturnType<typeof parseConfigDocument>;
  try {
    doc = parseConfigDocument(content);
  } catch {
    throw new Error('Invalid v8 configuration mapping');
  }
  if (!isMap(doc.contents) || doc.get('config-version') !== 8)
    throw new Error('Invalid v8 configuration mapping');
}

export const configFileApi = {
  async fetchConfigYaml(): Promise<ConfigYamlSnapshot> {
    const generation = apiClient.getConnectionGeneration();
    const response = await apiClient.getRaw('/config.yaml', {
      responseType: 'text',
      headers: { Accept: YAML_ACCEPT },
    });
    guardConnection(generation);
    const data: unknown = response.data;
    if (typeof data !== 'string') throw new Error('Invalid configuration response');
    assertV8ConfigMapping(data);
    return Object.freeze({
      content: data,
      generation,
      supportsCompaction: response.headers['x-cpa-codex-compaction'] === '1',
      supportsCodexVideo: response.headers['x-cpa-codex-video'] === '1',
      supportsRawYaml: response.headers['x-cpa-config-raw'] === '1',
      revision: configRevision(response, true),
    });
  },

  // 下载原文件时保留原始字节。编辑器仍然只使用经校验的 V8 配置快照。
  async downloadStoredYaml(generation: number): Promise<Blob> {
    guardConnection(generation);
    const response = await apiClient.getRaw('/config.yaml', {
      params: { raw: true },
      responseType: 'blob',
      headers: { Accept: YAML_ACCEPT },
    });
    guardConnection(generation);
    if (response.headers['x-cpa-config-raw'] !== '1' || !(response.data instanceof Blob)) {
      throw new Error('Raw configuration unavailable');
    }
    configRevision(response, true);
    return response.data;
  },

  /** 412/428 surface to the caller as a conflict; the draft must be reviewed against a reload. */
  async saveConfigYaml(content: string, snapshot: ConfigYamlSnapshot): Promise<void> {
    const { generation, revision } = snapshot;
    guardConnection(generation);
    assertV8ConfigMapping(content);
    if (!revision) throw configRevisionUnavailable();
    if (!snapshot.supportsCompaction) {
      const compact = (yaml: string) => JSON.stringify(parseConfigDocument(yaml).toJS()?.client?.codex?.compaction);
      if (compact(snapshot.content) !== compact(content))
        throw unsupportedConfigField('client.codex.compaction', i18n.t('compaction.unsupported') || 'client.codex.compaction');
    }
    if (!snapshot.supportsCodexVideo) {
      const video = (yaml: string) =>
        JSON.stringify(parseConfigDocument(yaml).toJS()?.multimedia?.['codex-video']);
      if (video(snapshot.content) !== video(content)) {
        throw unsupportedConfigField('multimedia.codex-video', i18n.t('config_management.visual.sections.network.codex_video_unavailable'));
      }
    }
    await apiClient.put('/config.yaml', content, {
      headers: {
        'Content-Type': 'application/yaml',
        Accept: 'application/json, text/plain, */*',
        'If-Match': revision,
      },
    });
    guardConnection(generation);
  },
};
