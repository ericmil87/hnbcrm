import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { Spinner } from "@/components/ui/Spinner";
import {
  createFieldArgs,
  labelsFormOf,
  labelsPatch,
  memberItemsPatch,
  shopExtensionOn,
  updateFieldArgs,
} from "@/lib/catalogSettingsForm";
import { labelsOf } from "@/lib/catalogItemLabel";
import { mutationErrorMessage } from "@/lib/errors";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { FieldsSection } from "./FieldsSection";
import { LabelsSection } from "./LabelsSection";
import { MemberRulesSection } from "./MemberRulesSection";
import { ShopSection } from "./ShopSection";
import { TemplateSection } from "./TemplateSection";

interface CatalogSettingsSectionsProps {
  organizationId: Id<"organizations">;
  settings: FunctionReturnType<typeof api.catalogSettings.getSettings>;
}

/** Everything below the module switch. Mounted only with the module on. */
export function CatalogSettingsSections({ organizationId, settings }: CatalogSettingsSectionsProps) {
  // The server says what this person can do (`null` = no access); the screen does not work it out again.
  const access = useQuery(api.catalog.getViewerAccess, { organizationId });
  const canManage = access?.canManage === true;
  const organizations = useQuery(api.organizations.getUserOrganizations, {});
  const defs = useQuery(api.catalogFields.listFieldDefs, access ? { organizationId, includeArchived: true } : "skip");
  const templates = useQuery(api.catalogFields.listTemplates, canManage ? { organizationId } : "skip");

  const updateSettings = useMutation(api.catalogSettings.updateSettings);
  const createField = useMutation(api.catalogFields.createFieldDef);
  const updateField = useMutation(api.catalogFields.updateFieldDef);
  const archiveField = useMutation(api.catalogFields.archiveFieldDef);
  const restoreField = useMutation(api.catalogFields.restoreFieldDef);
  const reorderFields = useMutation(api.catalogFields.reorderFieldDefs);
  const applyTemplate = useMutation(api.catalogFields.applyTemplate);

  if (access === null) {
    return (
      <p className="text-sm text-text-secondary">
        <Trans>Você não tem acesso ao catálogo.</Trans>
      </p>
    );
  }
  if (access === undefined || organizations === undefined || defs === undefined || (canManage && templates === undefined)) {
    return (
      <div className="flex justify-center py-8">
        <Spinner />
      </div>
    );
  }

  const org = organizations.find((o: { _id: string } | null) => o?._id === organizationId);
  const shop = shopExtensionOn(org?.settings.catalog?.extensions?.shop, settings.released);

  const fail = (error: unknown) => toast.error(mutationErrorMessage(error, t`Não foi possível salvar.`));
  const attempt = async (action: () => Promise<unknown>, done?: string) => {
    try {
      await action();
      if (done) toast.success(done);
    } catch (error) {
      fail(error);
    }
  };
  /** For the field form: the refusal stays next to the inputs instead of only in a toast. */
  const refusal = async (action: () => Promise<unknown>, done: string) => {
    try {
      await action();
      toast.success(done);
      return null;
    } catch (error) {
      return mutationErrorMessage(error, t`Não foi possível salvar o campo.`);
    }
  };
  const fieldId = (id: string) => id as Id<"catalogFieldDefs">;
  const labels = labelsFormOf(settings);

  return (
    <div className="space-y-4">
      {!canManage && (
        <p role="status" className="rounded-field border border-border bg-surface-sunken p-3 text-sm text-text-secondary">
          <Trans>Você pode ver estas configurações, mas só quem administra o catálogo pode mudá-las.</Trans>
        </p>
      )}
      {canManage && templates && (
        <TemplateSection
          templates={templates}
          defs={defs}
          applied={settings.template}
          customLabels={settings.customLabels}
          shop={shop}
          onApply={(template) =>
            attempt(async () => {
              const result = await applyTemplate({ organizationId, template });
              const count = result.created.length;
              toast.success(count > 0 ? t`Modelo aplicado. Campos criados: ${count}` : t`Modelo aplicado. Nenhum campo novo.`);
            })
          }
        />
      )}
      <LabelsSection
        key={`labels:${labels.singular}|${labels.plural}`}
        stored={labels}
        canEdit={canManage}
        onSave={(form) => attempt(() => updateSettings({ organizationId, patch: labelsPatch(form) }), t`Nome salvo`)}
      />
      <FieldsSection
        defs={defs}
        canEdit={canManage}
        onCreate={(form) => refusal(() => createField({ organizationId, ...createFieldArgs(form) }), t`Campo criado`)}
        onUpdate={(id, form) =>
          refusal(() => updateField({ organizationId, fieldId: fieldId(id), ...updateFieldArgs(form) }), t`Campo salvo`)
        }
        onArchive={(id) => attempt(() => archiveField({ organizationId, fieldId: fieldId(id) }), t`Campo arquivado`)}
        onRestore={(id) => attempt(() => restoreField({ organizationId, fieldId: fieldId(id) }), t`Campo restaurado`)}
        onReorder={(ids) => attempt(() => reorderFields({ organizationId, fieldIds: ids.map(fieldId) }))}
      />
      <MemberRulesSection
        rules={settings.memberItems}
        labels={labelsOf(settings)}
        canEdit={canManage}
        onChange={(change) =>
          attempt(
            () => updateSettings({ organizationId, patch: memberItemsPatch(settings.memberItems, change) }),
            t`Regras salvas`,
          )
        }
      />
      <ShopSection
        enabled={shop}
        canEdit={canManage}
        onChange={(enabled) =>
          attempt(
            () => updateSettings({ organizationId, patch: { extensions: { shop: enabled } } }),
            enabled ? t`Extensão Loja ligada` : t`Extensão Loja desligada`,
          )
        }
      />
    </div>
  );
}
