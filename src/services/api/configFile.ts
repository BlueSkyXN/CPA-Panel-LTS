import i18n from 'i18next';
import { isMap } from 'yaml';
import { parseConfigDocument } from '@/utils/v8VisualProjection';
import { apiClient } from './client';
import { configRevision, configRevisionUnavailable } from './configRevision';

export interface ConfigYamlSnapshot {
  readonly supportsCompaction?: boolean;
  readonly content: string;
  readonly generation: number;
  /** ETag of the v8 `/config.yaml` read; every save must send it as If-Match. */
  readonly revision: string;
}

const YAML_ACCEPT = 'application/yaml, text/yaml, text/plain';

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
      revision: configRevision(response, true),
    });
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
        throw new Error(i18n.t('compaction.unsupported') || 'client.codex.compaction');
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
