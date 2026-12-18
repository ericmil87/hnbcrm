import { useInlineCrud } from "@/hooks/useInlineCrud";
import { useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { Card } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Spinner } from "@/components/ui/Spinner";
import { Select } from "@/components/ui/Select";
import { Tabs, TabPanel } from "@/components/ui/Tabs";
import { Trans } from "@lingui/react/macro";
import { t } from "@lingui/core/macro";


const EMPTY_FORM = { name: "", key: "", type: "text" as string, options: "", isRequired: false };

export function CustomFieldsPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { showForm, editingId, form, startCreate, startEdit, cancel, saved, patchForm, askDelete, cancelDelete, confirmDeleteId } =
    useInlineCrud(EMPTY_FORM);
  const [entityTab, setEntityTab] = useState<"lead" | "contact">("lead");

  const fieldDefs = useQuery(api.fieldDefinitions.getFieldDefinitions, {
    organizationId,
    entityType: entityTab,
  });
  const createField = useMutation(api.fieldDefinitions.createFieldDefinition);
  const updateField = useMutation(api.fieldDefinitions.updateFieldDefinition);
  const deleteField = useMutation(api.fieldDefinitions.deleteFieldDefinition);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const options = form.options ? form.options.split(",").map(s => s.trim()).filter(Boolean) : undefined;
      if (editingId) {
        await updateField({
          fieldDefinitionId: editingId as Id<"fieldDefinitions">,
          name: form.name,
          type: form.type as any,
          options,
          isRequired: form.isRequired,
        });
      } else {
        await createField({
          organizationId,
          name: form.name,
          key: form.key,
          type: form.type as any,
          entityType: entityTab,
          options,
          isRequired: form.isRequired,
          order: fieldDefs?.length || 0,
        });
      }
      saved();
    } catch (error) {
      console.error("Failed to save field definition:", error);
    }
  };

  const handleEdit = (field: any) => {
    startEdit(field._id, {
      name: field.name,
      key: field.key,
      type: field.type,
      options: field.options?.join(", ") || "",
      isRequired: field.isRequired,
    });
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteField({ fieldDefinitionId: id as Id<"fieldDefinitions"> });
    } catch (error) {
      console.error("Failed to delete:", error);
    }
  };

  return (
    <Card>
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-semibold text-text-primary"><Trans>Campos personalizados</Trans></h3>
        <Button
          onClick={() => startCreate()}
        >
          <Trans>Adicionar campo</Trans>
        </Button>
      </div>

      <Tabs
        value={entityTab}
        onValueChange={(v) => setEntityTab(v as "lead" | "contact")}
        items={[
          { id: "lead", label: t`Leads` },
          { id: "contact", label: t`Contatos` },
        ]}
        ariaLabel={t`Tipo de entidade dos campos`}
        variant="pills"
        idPrefix="custom-fields"
        className="mb-4"
      />

      <TabPanel id={entityTab} idPrefix="custom-fields">
      {!fieldDefs && (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      )}

      {fieldDefs && fieldDefs.length > 0 ? (
        <div className="space-y-2">
          {fieldDefs.map((field) => (
            <div key={field._id} className="flex items-center justify-between p-3 bg-surface-sunken rounded-lg">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium text-text-primary">{field.name}</span>
                <span className="text-sm text-text-muted">({field.key})</span>
                <Badge variant="info">{field.type}</Badge>
                {field.entityType && (
                  <Badge variant="brand">{field.entityType === "lead" ? <Trans>Lead</Trans> : <Trans>Contato</Trans>}</Badge>
                )}
                {field.isRequired && <Badge variant="error"><Trans>Obrigatório</Trans></Badge>}
              </div>
              <div className="flex gap-2">
                <button onClick={() => handleEdit(field)} className="text-sm text-brand-500 hover:text-brand-400"><Trans>Editar</Trans></button>
                <button onClick={() => askDelete(field._id)} className="text-sm text-semantic-error hover:text-semantic-error/80"><Trans>Excluir</Trans></button>
              </div>
            </div>
          ))}
        </div>
      ) : fieldDefs ? (
        <p className="text-text-secondary"><Trans>Nenhum campo personalizado definido.</Trans></p>
      ) : null}
      </TabPanel>

      <ConfirmDialog
        open={!!confirmDeleteId}
        onClose={cancelDelete}
        onConfirm={() => {
          if (confirmDeleteId) handleDelete(confirmDeleteId);
        }}
        title={t`Excluir campo personalizado`}
        description={t`Tem certeza que deseja excluir este campo personalizado? Esta ação não pode ser desfeita.`}
        confirmLabel={t`Excluir`}
        variant="danger"
      />

      <Modal
        open={showForm}
        onClose={() => cancel()}
        title={editingId ? t`Editar campo personalizado` : t`Adicionar campo personalizado`}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <Input
            label={t`Nome`}
            type="text"
            value={form.name}
            onChange={(e) => patchForm({ name: e.target.value })}
            required
          />
          {!editingId && (
            <Input
              label={t`Chave`}
              type="text"
              value={form.key}
              onChange={(e) => patchForm({ key: e.target.value })}
              placeholder="unique_key"
              required
            />
          )}
          <div>
            <Select
            label={t`Tipo`}
            value={form.type}
            onValueChange={(type) => patchForm({ type })}
            options={[
              { value: "text", label: t`Texto` },
              { value: "number", label: t`Número` },
              { value: "boolean", label: t`Sim ou não` },
              { value: "date", label: t`Data` },
              { value: "select", label: t`Lista de opções` },
              { value: "multiselect", label: t`Lista de várias opções` },
            ]}
          />
          </div>
          {(form.type === "select" || form.type === "multiselect") && (
            <Input
              label={t`Opções (separadas por vírgula)`}
              type="text"
              value={form.options}
              onChange={(e) => patchForm({ options: e.target.value })}
              placeholder={t`Opção 1, Opção 2, Opção 3`}
            />
          )}
          <Checkbox
            checked={form.isRequired}
            onChange={(e) => patchForm({ isRequired: e.target.checked })}
            label={t`Obrigatório`}
          />
          <div className="flex gap-2 pt-4">
            <Button type="button" variant="secondary" onClick={() => cancel()} className="flex-1"><Trans>Cancelar</Trans></Button>
            <Button type="submit" className="flex-1"><Trans>Salvar</Trans></Button>
          </div>
        </form>
      </Modal>
    </Card>
  );
}

