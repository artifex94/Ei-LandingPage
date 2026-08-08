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

function navMovil() {
  return screen.getByRole("navigation", { name: "Navegación principal" });
}

function navDesktop() {
  return screen.getByRole("navigation", { name: "Navegación principal de Mi Central" });
}

describe("PortalNav", () => {
  beforeEach(() => {
    pathname = "/portal/dashboard";
  });

  it("expone cinco destinos claros en la navegación móvil", () => {
    render(<PortalNav />);
    const nav = navMovil();

    expect(within(nav).getByRole("link", { name: "Inicio" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Pagos" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Tienda" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Ayuda" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Actividad" })).toBeInTheDocument();
    expect(within(nav).getAllByRole("link")).toHaveLength(5);
  });

  it("Mis servicios entra en el nav desktop pero no gasta uno de los 5 lugares del móvil", () => {
    render(<PortalNav />);

    expect(within(navDesktop()).getByRole("link", { name: "Mis servicios" })).toHaveAttribute(
      "href",
      "/portal/servicios",
    );

    const movil = navMovil();
    expect(within(movil).queryByRole("link", { name: "Servicios" })).toBeNull();
    expect(within(movil).getAllByRole("link")).toHaveLength(5);
  });

  it("marca Mis servicios como sección activa dentro del portal de servicios", () => {
    pathname = "/portal/servicios";
    render(<PortalNav />);

    expect(within(navDesktop()).getByRole("link", { name: "Mis servicios" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("marca la sección activa incluso en una ruta secundaria", () => {
    pathname = "/portal/solicitudes";
    render(<PortalNav />);

    expect(within(navMovil()).getByRole("link", { name: "Ayuda" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});

describe("PortalNav — Tienda", () => {
  beforeEach(() => {
    pathname = "/portal/dashboard";
  });

  it("la tienda está en los dos navs: es el destino que sólo existe si se lo ve", () => {
    render(<PortalNav />);

    expect(within(navDesktop()).getByRole("link", { name: "Tienda" })).toHaveAttribute(
      "href",
      "/portal/tienda",
    );
    expect(within(navMovil()).getByRole("link", { name: "Tienda" })).toHaveAttribute(
      "href",
      "/portal/tienda",
    );
  });

  it("Mi perfil cede su lugar del móvil a la tienda pero sigue en el nav desktop", () => {
    render(<PortalNav />);

    expect(within(navDesktop()).getByRole("link", { name: "Mi perfil" })).toHaveAttribute(
      "href",
      "/portal/perfil",
    );
    expect(within(navMovil()).queryByRole("link", { name: "Perfil" })).toBeNull();
  });

  it("marca la tienda como sección activa en el detalle de un pedido", () => {
    pathname = "/portal/tienda/pedidos/8e2f0e6a-1111-4222-8333-444455556666";
    render(<PortalNav />);

    expect(within(navMovil()).getByRole("link", { name: "Tienda" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("marca la tienda como sección activa en la ficha de un producto", () => {
    pathname = "/portal/tienda/SENS-PIR-01";
    render(<PortalNav />);

    expect(within(navDesktop()).getByRole("link", { name: "Tienda" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});
