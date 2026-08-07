import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortalNav } from "./PortalNav";

let pathname = "/portal/dashboard";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));

vi.mock("@/components/ui/LogoutButton", () => ({
  LogoutButton: () => <button type="button">Salir</button>,
}));

describe("PortalNav", () => {
  beforeEach(() => {
    pathname = "/portal/dashboard";
  });

  it("expone cinco destinos claros en la navegación móvil", () => {
    render(<PortalNav />);
    const nav = screen.getByRole("navigation", { name: "Navegación principal" });

    expect(within(nav).getByRole("link", { name: "Inicio" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Pagos" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Ayuda" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Actividad" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Perfil" })).toBeInTheDocument();
    expect(within(nav).getAllByRole("link")).toHaveLength(5);
  });

  it("Mis servicios entra en el nav desktop pero no gasta uno de los 5 lugares del móvil", () => {
    render(<PortalNav />);

    const desktop = screen.getByRole("navigation", { name: "Navegación principal de Mi Central" });
    expect(within(desktop).getByRole("link", { name: "Mis servicios" })).toHaveAttribute(
      "href",
      "/portal/servicios",
    );

    const movil = screen.getByRole("navigation", { name: "Navegación principal" });
    expect(within(movil).queryByRole("link", { name: "Servicios" })).toBeNull();
    expect(within(movil).getAllByRole("link")).toHaveLength(5);
  });

  it("marca Mis servicios como sección activa dentro del portal de servicios", () => {
    pathname = "/portal/servicios";
    render(<PortalNav />);
    const desktop = screen.getByRole("navigation", { name: "Navegación principal de Mi Central" });

    expect(within(desktop).getByRole("link", { name: "Mis servicios" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("marca la sección activa incluso en una ruta secundaria", () => {
    pathname = "/portal/solicitudes";
    render(<PortalNav />);
    const nav = screen.getByRole("navigation", { name: "Navegación principal" });

    expect(within(nav).getByRole("link", { name: "Ayuda" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});
