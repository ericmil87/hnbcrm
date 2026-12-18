import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import { toast } from "sonner";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { CustomFieldsRenderer } from "@/components/CustomFieldsRenderer";
import { ChevronDown, ChevronUp } from "lucide-react";
import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface CreateContactModalProps {
  organizationId: Id<"organizations">;
  onClose: () => void;
}

export function CreateContactModal({ organizationId, onClose }: CreateContactModalProps) {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [company, setCompany] = useState("");
  const [title, setTitle] = useState("");
  const [whatsappNumber, setWhatsappNumber] = useState("");
  const [telegramUsername, setTelegramUsername] = useState("");
  const [tags, setTags] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Expandable section toggle
  const [showMoreFields, setShowMoreFields] = useState(false);

  // Social fields
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [instagramUrl, setInstagramUrl] = useState("");
  const [facebookUrl, setFacebookUrl] = useState("");
  const [twitterUrl, setTwitterUrl] = useState("");

  // Location fields
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [country, setCountry] = useState("");

  // Professional fields
  const [industry, setIndustry] = useState("");
  const [companySize, setCompanySize] = useState("");
  const [cnpj, setCnpj] = useState("");
  const [companyWebsite, setCompanyWebsite] = useState("");

  // Custom fields
  const [customFields, setCustomFields] = useState<Record<string, any>>({});

  const createContact = useMutation(api.contacts.createContact);

  // Query for required custom field definitions
  const fieldDefinitions = useQuery(
    api.fieldDefinitions.getFieldDefinitions,
    { organizationId, entityType: "contact" }
  );

  const requiredFields = fieldDefinitions?.filter((f) => f.isRequired) || [];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // At least one field must be filled
    if (
      !firstName.trim() &&
      !lastName.trim() &&
      !email.trim() &&
      !phone.trim() &&
      !company.trim()
    ) {
      toast.error(tr`Forneça pelo menos um nome, e-mail, telefone ou empresa`);
      return;
    }

    setSubmitting(true);

    // Validate required custom fields
    for (const field of requiredFields) {
      const value = customFields[field.key];
      if (value === undefined || value === null || value === "") {
        const fieldName = field.name;
        toast.error(tr`Campo obrigatório: ${fieldName}`);
        setSubmitting(false);
        return;
      }
    }

    const createPromise = createContact({
      organizationId,
      firstName: firstName.trim() || undefined,
      lastName: lastName.trim() || undefined,
      email: email.trim() || undefined,
      phone: phone.trim() || undefined,
      company: company.trim() || undefined,
      title: title.trim() || undefined,
      whatsappNumber: whatsappNumber.trim() || undefined,
      telegramUsername: telegramUsername.trim() || undefined,
      tags: tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean) || undefined,
      // Enrichment fields
      linkedinUrl: linkedinUrl.trim() || undefined,
      instagramUrl: instagramUrl.trim() || undefined,
      facebookUrl: facebookUrl.trim() || undefined,
      twitterUrl: twitterUrl.trim() || undefined,
      city: city.trim() || undefined,
      state: state.trim() || undefined,
      country: country.trim() || undefined,
      industry: industry.trim() || undefined,
      companySize: companySize || undefined,
      cnpj: cnpj.trim() || undefined,
      companyWebsite: companyWebsite.trim() || undefined,
      customFields: Object.keys(customFields).length > 0 ? customFields : undefined,
    });

    toast.promise(createPromise, {
      loading: tr`Criando contato…`,
      success: () => {
        onClose();
        return tr`Contato criado com sucesso`;
      },
      error: tr`Não foi possível criar o contato.`,
    });

    try {
      await createPromise;
    } catch (err) {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={true} onClose={onClose} title={tr`Criar novo contato`}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[13px] font-medium text-text-secondary mb-1">
              <Trans>Nome</Trans>
            </label>
            <input
              type="text"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
              style={{ fontSize: "16px" }}
            />
          </div>
          <div>
            <label className="block text-[13px] font-medium text-text-secondary mb-1">
              <Trans>Sobrenome</Trans>
            </label>
            <input
              type="text"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
              style={{ fontSize: "16px" }}
            />
          </div>
        </div>

        <div>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            <Trans>E-mail</Trans>
          </label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
            style={{ fontSize: "16px" }}
          />
        </div>

        <div>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            <Trans>Telefone</Trans>
          </label>
          <input
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
            style={{ fontSize: "16px" }}
          />
        </div>

        <div>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            <Trans>Empresa</Trans>
          </label>
          <input
            type="text"
            value={company}
            onChange={(e) => setCompany(e.target.value)}
            className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
            style={{ fontSize: "16px" }}
          />
        </div>

        <div>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            <Trans>Cargo</Trans>
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
            style={{ fontSize: "16px" }}
          />
        </div>

        <div>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            WhatsApp
          </label>
          <input
            type="text"
            value={whatsappNumber}
            onChange={(e) => setWhatsappNumber(e.target.value)}
            className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
            style={{ fontSize: "16px" }}
          />
        </div>

        <div>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            Telegram
          </label>
          <input
            type="text"
            value={telegramUsername}
            onChange={(e) => setTelegramUsername(e.target.value)}
            placeholder="@username"
            className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
            style={{ fontSize: "16px" }}
          />
        </div>

        <div>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            <Trans>Etiquetas (separadas por vírgula)</Trans>
          </label>
          <input
            type="text"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
            placeholder="cliente, vip, parceiro"
            className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
            style={{ fontSize: "16px" }}
          />
        </div>

        {/* Required Custom Fields */}
        {requiredFields.length > 0 && (
          <div className="space-y-3">
            <div className="text-sm font-semibold text-text-primary border-t border-border pt-3">
              <Trans>Campos obrigatórios</Trans>
            </div>
            <CustomFieldsRenderer
              fieldDefinitions={requiredFields}
              customFields={customFields}
              editing={true}
              onChange={(key, value) => setCustomFields({ ...customFields, [key]: value })}
            />
          </div>
        )}

        {/* Expandable "Mais campos" section */}
        <div className="border-t border-border pt-3">
          <button
            type="button"
            onClick={() => setShowMoreFields(!showMoreFields)}
            className="flex items-center gap-2 w-full text-sm font-medium text-text-secondary hover:text-text-primary transition-colors"
          >
            {showMoreFields ? (
              <ChevronUp size={16} />
            ) : (
              <ChevronDown size={16} />
            )}
            <Trans>Mais campos</Trans>
          </button>
        </div>

        {showMoreFields && (
          <div className="space-y-4 animate-in fade-in duration-200">
            {/* Social Section */}
            <div className="space-y-3">
              <div className="text-sm font-semibold text-text-primary"><Trans>Redes sociais</Trans></div>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1">
                  LinkedIn
                </label>
                <input
                  type="url"
                  value={linkedinUrl}
                  onChange={(e) => setLinkedinUrl(e.target.value)}
                  placeholder="https://linkedin.com/in/..."
                  className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                  style={{ fontSize: "16px" }}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1">
                  Instagram
                </label>
                <input
                  type="url"
                  value={instagramUrl}
                  onChange={(e) => setInstagramUrl(e.target.value)}
                  placeholder="https://instagram.com/..."
                  className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                  style={{ fontSize: "16px" }}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1">
                  Facebook
                </label>
                <input
                  type="url"
                  value={facebookUrl}
                  onChange={(e) => setFacebookUrl(e.target.value)}
                  placeholder="https://facebook.com/..."
                  className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                  style={{ fontSize: "16px" }}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1">
                  Twitter/X
                </label>
                <input
                  type="url"
                  value={twitterUrl}
                  onChange={(e) => setTwitterUrl(e.target.value)}
                  placeholder="https://twitter.com/..."
                  className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                  style={{ fontSize: "16px" }}
                />
              </div>
            </div>

            {/* Location Section */}
            <div className="space-y-3">
              <div className="text-sm font-semibold text-text-primary"><Trans>Localização</Trans></div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-text-secondary mb-1">
                    <Trans>Cidade</Trans>
                  </label>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                    style={{ fontSize: "16px" }}
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-text-secondary mb-1">
                    <Trans>Estado</Trans>
                  </label>
                  <input
                    type="text"
                    value={state}
                    onChange={(e) => setState(e.target.value)}
                    className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                    style={{ fontSize: "16px" }}
                  />
                </div>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1">
                  <Trans>País</Trans>
                </label>
                <input
                  type="text"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                  style={{ fontSize: "16px" }}
                />
              </div>
            </div>

            {/* Professional Section */}
            <div className="space-y-3">
              <div className="text-sm font-semibold text-text-primary"><Trans>Dados profissionais</Trans></div>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1">
                  <Trans>Ramo de atividade</Trans>
                </label>
                <input
                  type="text"
                  value={industry}
                  onChange={(e) => setIndustry(e.target.value)}
                  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
                  placeholder="Tecnologia, Saúde, etc."
                  className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                  style={{ fontSize: "16px" }}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1">
                  <Trans>Tamanho da empresa</Trans>
                </label>
                <select
                  value={companySize}
                  onChange={(e) => setCompanySize(e.target.value)}
                  className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                  style={{ fontSize: "16px" }}
                >
                  <option value="">{tr`Selecionar…`}</option>
                  <option value="1-10">{tr`1-10 funcionários`}</option>
                  <option value="11-50">{tr`11-50 funcionários`}</option>
                  <option value="51-200">{tr`51-200 funcionários`}</option>
                  <option value="201-1000">{tr`201-1000 funcionários`}</option>
                  <option value="1000+">{tr`1000+ funcionários`}</option>
                </select>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1">
                  CNPJ
                </label>
                <input
                  type="text"
                  value={cnpj}
                  onChange={(e) => setCnpj(e.target.value)}
                  placeholder="00.000.000/0000-00"
                  className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                  style={{ fontSize: "16px" }}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-text-secondary mb-1">
                  <Trans>Site da empresa</Trans>
                </label>
                <input
                  type="url"
                  value={companyWebsite}
                  onChange={(e) => setCompanyWebsite(e.target.value)}
                  placeholder="https://exemplo.com.br"
                  className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
                  style={{ fontSize: "16px" }}
                />
              </div>
            </div>
          </div>
        )}

        <div className="flex gap-2 pt-4">
          <Button
            type="button"
            onClick={onClose}
            variant="secondary"
            size="md"
            className="flex-1"
          >
            <Trans>Cancelar</Trans>
          </Button>
          <Button
            type="submit"
            disabled={submitting}
            variant="primary"
            size="md"
            className="flex-1"
          >
            {submitting ? tr`Criando...` : tr`Criar Contato`}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
