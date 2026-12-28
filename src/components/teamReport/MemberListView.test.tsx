import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/test/render";
import { NOW } from "@/test/teamFixture";
import { MemberListView, type MemberListViewProps } from "./MemberListView";

function show(over: Partial<MemberListViewProps> = {}) {
  const noop = vi.fn();
  return renderWithRouter(
    <MemberListView
      title="Parados de Bia Souza"
      total="2"
      bucket="stalled"
      options={[{ value: "stalled", label: "Parados" }]}
      definition="Leads parados."
      sinceText={() => "há 2 dias"}
      waiting={false}
      hidden={0}
      canSeeTeam
      now={NOW}
      rows={[]}
      status="ready"
      notMeasured={null}
      truncated={false}
      hasMore={false}
      morePhase="idle"
      isRefreshing={false}
      onBucketChange={noop}
      onBack={noop}
      onRefresh={noop}
      onRetry={noop}
      onLoadMore={noop}
      onDownload={noop}
      {...over}
    />
  );
}
const box = (container: HTMLElement) => container.querySelector(".bg-surface-raised.rounded-card");

describe("lista por trás de um número", () => {
  it("vazia sem ocultos: diz que não há nada", () => {
    show({ total: "0" });
    expect(screen.getByText("Nada nesta lista agora")).toBeInTheDocument();
  });

  it("vazia só com ocultos: sem a caixa vazia, com o aviso", () => {
    const { container } = show({ hidden: 2 });
    expect(box(container)).toBeNull();
    expect(screen.queryByText("Nada nesta lista agora")).not.toBeInTheDocument();
    expect(screen.getByText("2 itens desta lista já não existem na conta")).toBeInTheDocument();
  });
});
