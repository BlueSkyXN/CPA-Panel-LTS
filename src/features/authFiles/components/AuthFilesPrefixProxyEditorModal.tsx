import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { ProxyUrlField } from '@/components/common/ProxyUrlField';
import { Input } from '@/components/ui/Input';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import type {
  PrefixProxyEditorField,
  PrefixProxyEditorFieldValue,
  PrefixProxyEditorState,
} from '@/features/authFiles/hooks/useAuthFilesPrefixProxyEditor';
import {
  supportsAuthFileUsingApi,
  supportsAuthFileWebsockets,
} from '@/features/authFiles/constants';
import { MAX_CREDENTIAL_WEIGHT } from '@/utils/credentialWeight';
import styles from '@/pages/AuthFilesPage.module.scss';

export type AuthFilesPrefixProxyEditorModalProps = {
  disableControls: boolean;
  modelPolicySupported: boolean;
  editor: PrefixProxyEditorState | null;
  updatedText: string;
  dirty: boolean;
  onClose: () => void;
  onCopyText: (text: string) => void | Promise<void>;
  onSave: () => void;
  onChange: (field: PrefixProxyEditorField, value: PrefixProxyEditorFieldValue) => void;
};

export function AuthFilesPrefixProxyEditorModal(props: AuthFilesPrefixProxyEditorModalProps) {
  const { t } = useTranslation();
  const fieldId = useId();
  const {
    disableControls,
    modelPolicySupported,
    editor,
    updatedText,
    dirty,
    onClose,
    onCopyText,
    onSave,
    onChange,
  } = props;
  const formatJsonText = (text: string) => {
    if (!text) return '';
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  };
  const previewText = formatJsonText(updatedText);
  const invalidContentPreview = editor?.invalidContentPreview ?? '';

  return (
    <Modal
      open={Boolean(editor)}
      onClose={onClose}
      closeDisabled={editor?.saving === true}
      width={720}
      className={styles.authFileEditorModal}
      title={
        <div className={styles.authFileModalTitle}>
          {/* 空白文本节点只为可访问名服务：grid 布局不渲染纯空白匿名项，视觉不受影响，
              缺了它屏幕阅读器会把标题与文件名黏成一个词。 */}
          <span>{t('auth_files.prefix_proxy_button')}</span>
          {editor?.fileName ? ' ' : null}
          {editor?.fileName && (
            <span className={styles.authFileModalFileName} title={editor.fileName}>
              {editor.fileName}
            </span>
          )}
        </div>
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={editor?.saving === true}>
            {dirty ? t('common.cancel') : t('common.close')}
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              if (!updatedText) return;
              void onCopyText(updatedText);
            }}
            disabled={editor?.saving === true || !updatedText}
          >
            {t('credential_ui.copy_json')}
          </Button>
          <Button
            onClick={onSave}
            loading={editor?.saving === true}
            disabled={
              disableControls ||
              editor?.saving === true ||
              !dirty ||
              !editor?.json ||
              Boolean(editor?.headersTouched && editor.headersError) ||
              Boolean(editor?.weightError)
            }
          >
            {t('common.save')}
          </Button>
        </>
      }
    >
      {editor && (
        <div className={styles.prefixProxyEditor}>
          {editor.loading ? (
            <div className={styles.prefixProxyLoading}>
              <LoadingSpinner size={14} />
              <span>{t('auth_files.prefix_proxy_loading')}</span>
            </div>
          ) : (
            <>
              {editor.error && <div className={styles.prefixProxyError}>{editor.error}</div>}
              {editor.json && (
                <div className={styles.prefixProxyFields}>
                  <Input
                    label={t('auth_files.prefix_label')}
                    value={editor.prefix}
                    disabled={disableControls || editor.saving || !editor.json}
                    onChange={(e) => onChange('prefix', e.target.value)}
                  />
                  <ProxyUrlField
                    label={t('auth_files.proxy_url_label')}
                    value={editor.proxyUrl}
                    placeholder={t('auth_files.proxy_url_placeholder')}
                    disabled={disableControls || editor.saving || !editor.json}
                    onChange={(proxyUrl) => onChange('proxyUrl', proxyUrl)}
                  />
                  <div className={styles.routingFields}>
                    <Input
                      label={t('auth_files.priority_label')}
                      value={editor.priority}
                      placeholder={t('auth_files.priority_placeholder')}
                      hint={t('auth_files.priority_hint')}
                      disabled={disableControls || editor.saving || !editor.json}
                      onChange={(e) => onChange('priority', e.target.value)}
                    />
                    <Input
                      label={t('auth_files.weight_label')}
                      value={editor.weight}
                      type="number"
                      step="1"
                      max={MAX_CREDENTIAL_WEIGHT}
                      placeholder="1"
                      hint={t('auth_files.weight_hint')}
                      error={editor.weightError ?? undefined}
                      disabled={disableControls || editor.saving || !editor.json}
                      onChange={(e) => onChange('weight', e.target.value)}
                    />
                  </div>
                  {supportsAuthFileWebsockets(editor.providerKey) && (
                    <div className="form-group">
                      <label>{t('auth_files.websockets_label')}</label>
                      <ToggleSwitch
                        checked={editor.websockets}
                        onChange={(value) => onChange('websockets', value)}
                        disabled={disableControls || editor.saving || !editor.json}
                        ariaLabel={t('auth_files.websockets_label')}
                      />
                      <div className="hint">{t('auth_files.websockets_hint')}</div>
                    </div>
                  )}
                  {supportsAuthFileUsingApi(editor.providerKey) && (
                    <div className="form-group">
                      <label>{t('auth_files.using_api_label')}</label>
                      <ToggleSwitch
                        checked={editor.usingApi}
                        onChange={(value) => onChange('usingApi', value)}
                        disabled={disableControls || editor.saving || !editor.json}
                        ariaLabel={t('auth_files.using_api_label')}
                      />
                      <div className="hint">{t('auth_files.using_api_hint')}</div>
                    </div>
                  )}
                  <div className="form-group">
                    <label htmlFor={`${fieldId}-headers`}>{t('auth_files.headers_label')}</label>
                    <textarea
                      className={`input ${editor.headersError ? styles.prefixProxyTextareaInvalid : ''}`}
                      id={`${fieldId}-headers`}
                      aria-describedby={editor.headersError ? `${fieldId}-headers-error ${fieldId}-headers-help` : `${fieldId}-headers-help`}
                      value={editor.headersText}
                      placeholder={t('auth_files.headers_placeholder')}
                      rows={4}
                      aria-invalid={Boolean(editor.headersError)}
                      disabled={disableControls || editor.saving || !editor.json}
                      onChange={(e) => onChange('headersText', e.target.value)}
                    />
                    {editor.headersError && <div role="alert" id={`${fieldId}-headers-error`} className="error-box">{editor.headersError}</div>}
                    <div id={`${fieldId}-headers-help`} className="hint">{t('auth_files.headers_hint')}</div>
                  </div>
                  {modelPolicySupported && (
                    <>
                      <div className="form-group">
                        <label>{t('model_policy.account_section_label')}</label>
                        <div className="hint">{t('model_policy.account_section_hint')}</div>
                      </div>
                      <div className="form-group">
                        <label>{t('model_policy.allowlist_label')}</label>
                        <ToggleSwitch
                          checked={editor.modelPolicyAllowEnabled}
                          onChange={(value) => onChange('modelPolicyAllowEnabled', value)}
                          disabled={disableControls || editor.saving || !editor.json}
                          ariaLabel={t('model_policy.allowlist_label')}
                        />
                        <div className="hint">{t('model_policy.allowlist_hint')}</div>
                        <textarea
                          className="input"
                          value={editor.modelPolicyAllowText}
                          aria-label={t('model_policy.allowlist_label')}
                          placeholder={t('model_policy.models_placeholder')}
                          rows={3}
                          disabled={disableControls || editor.saving || !editor.json}
                          onChange={(e) => onChange('modelPolicyAllowText', e.target.value)}
                        />
                        {editor.modelPolicyAllowEnabled &&
                          editor.modelPolicyAllowText
                            .split(/[\n,]+/)
                            .map((entry) => entry.trim())
                            .filter(Boolean).length === 0 && (
                            <div className="hint">{t('model_policy.allow_empty_warning')}</div>
                          )}
                      </div>
                      <div className="form-group">
                        <label>{t('model_policy.denylist_label')}</label>
                        <ToggleSwitch
                          checked={editor.modelPolicyDenyEnabled}
                          onChange={(value) => onChange('modelPolicyDenyEnabled', value)}
                          disabled={disableControls || editor.saving || !editor.json}
                          ariaLabel={t('model_policy.denylist_label')}
                        />
                        <div className="hint">{t('model_policy.denylist_hint')}</div>
                        <textarea
                          className="input"
                          value={editor.modelPolicyDenyText}
                          aria-label={t('model_policy.denylist_label')}
                          placeholder={t('model_policy.models_placeholder')}
                          rows={3}
                          disabled={disableControls || editor.saving || !editor.json}
                          onChange={(e) => onChange('modelPolicyDenyText', e.target.value)}
                        />
                      </div>
                    </>
                  )}
                  <Input
                    label={t('auth_files.note_label')}
                    value={editor.note}
                    placeholder={t('auth_files.note_placeholder')}
                    hint={t('auth_files.note_hint')}
                    disabled={disableControls || editor.saving || !editor.json}
                    onChange={(e) => onChange('note', e.target.value)}
                  />
                </div>
              )}
              <details className={styles.previewDisclosure} key={editor.fileName} open={!editor.json}>
                <summary>{t('credential_ui.inspect_json')}</summary>
                <div className={styles.prefixProxyJsonWrapper}>
                  <label className={styles.prefixProxyLabel} htmlFor={`${fieldId}-info`}>
                    {t('auth_files.prefix_proxy_info_label')}
                  </label>
                  <textarea id={`${fieldId}-info`} className={styles.prefixProxyTextarea} rows={6} readOnly value={editor.fileInfoText} />
                </div>
                <div className={styles.prefixProxyJsonWrapper}>
                  {editor.json ? (
                    <>
                      <label className={styles.prefixProxyLabel} htmlFor={`${fieldId}-preview`}>
                        {t('auth_files.prefix_proxy_source_label')}
                      </label>
                      <textarea id={`${fieldId}-preview`} className={styles.prefixProxyTextarea} rows={8} readOnly value={previewText} />
                    </>
                  ) : (
                    <>
                      <strong>{t('auth_files.prefix_proxy_invalid_content_label')}</strong>
                      <pre className={styles.prefixProxyInvalidContentPreview}>{invalidContentPreview}</pre>
                    </>
                  )}
                </div>
              </details>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
