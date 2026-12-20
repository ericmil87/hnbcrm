import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FunnelToolbar } from "./FunnelToolbar";
import { DEFAULT_FUNNEL_FILTERS } from "@/lib/funnelFilters";

let mobile = false;
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => mobile }));
vi.mock("@/components/layout/pageHeader", () => ({ usePageHeader: () => undefined }));
vi.mock("./FunnelSelector", () => ({
  FunnelSelector: () => null,
  useFunnelBoardMenus: () => ({ archivedItems: [], settingsItems: [] }),
}));
vi.mock("./FunnelCardPicker", () => ({
  FunnelCardPicker: () => null,
  FunnelCardPrefsFields: () => null,
}));

function renderToolbar(filters = DEFAULT_FUNNEL_FILTERS) {
  const props = {
    selector: { selectedBoardId: null, archivedBoards: [], canCreateLead: false } as never,
    filters,
    onFiltersChange: vi.fn(),
    onClearFilters: vi.fn(),
    teamMembers: [],
    units: null,
    numberOptions: null,
    showArchived: false,
    onToggleArchived: vi.fn(),
    cardPrefs: {} as never,
    onCardPrefsChange: vi.fn(),
  };
  render(<FunnelToolbar {...props} />);
  return props;
}

describe("FunnelToolbar Limpar filtros fecha o prazo livre", () => {
  beforeEach(() => {
    mobile = false;
  });

  it("desktop: com outro filtro ativo, Limpar filtros fecha o campo aberto e vazio", () => {
    const props = renderToolbar({ ...DEFAULT_FUNNEL_FILTERS, priority: "high" });
    fireEvent.change(screen.getByLabelText("Filtrar por sem contato nosso"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Dias sem contato nosso")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(props.onClearFilters).toHaveBeenCalled();
    expect(screen.queryByLabelText("Dias sem contato nosso")).not.toBeInTheDocument();
  });

  it("celular: Limpar filtros da folha fecha o campo aberto e vazio", () => {
    mobile = true;
    const props = renderToolbar({ ...DEFAULT_FUNNEL_FILTERS, priority: "high" });
    fireEvent.click(screen.getByRole("button", { name: /^Filtros/ }));
    fireEvent.change(screen.getByLabelText("Sem contato nosso"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Dias sem contato nosso")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Limpar filtros" }));
    expect(props.onFiltersChange).toHaveBeenCalled();
    expect(screen.queryByLabelText("Dias sem contato nosso")).not.toBeInTheDocument();
  });
});
