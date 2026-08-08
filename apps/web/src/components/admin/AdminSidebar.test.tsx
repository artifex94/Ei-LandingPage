import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminSidebar } from "./AdminSidebar";

let pathname = "/admin/dashboard";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));

vi.mock("@/components/ui/LogoutButton", () => ({
  LogoutButton: ({ compact }: { compact?: boolean }) => (
    <button type="button">{compact ? "→" : "Cerrar sesión"}</button>
  ),
}));

function navDesktop() {
  return screen.getByRole("navigation", { name: "Navegación del administrador" });
}

describe("AdminSidebar — colapso a solo íconos", () => {
  beforeEach(() => {
    pathname = "/admin/dashboard";
    localStorage.clear();
  });

  it("arranca expandido: labels visibles y ancho w-56", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    const nav = navDesktop();
    expect(nav.className).toContain("w-56");
    expect(within(nav).getByRole("link", { name: "Dashboard" })).toHaveTextContent("Dashboard");
    expect(within(nav).getByRole("button", { name: "Colapsar barra de navegación" })).toBeInTheDocument();
  });

  it("al colapsar: w-16, links solo-ícono con label accesible y persiste en localStorage", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" otsPendientes={3} />);
    fireEvent.click(screen.getByRole("button", { name: "Colapsar barra de navegación" }));

    const nav = navDesktop();
    expect(nav.className).toContain("w-16");
    // El label vive en aria-label/title, no como texto visible
    const link = within(nav).getByRole("link", { name: "Órdenes de trabajo (3)" });
    expect(link).toHaveAttribute("title", "Órdenes de trabajo (3)");
    expect(link).not.toHaveTextContent("Órdenes de trabajo");
    // Los toggles de grupo desaparecen en modo ícono
    expect(within(nav).queryByRole("button", { name: /Pendientes/ })).toBeNull();
    expect(localStorage.getItem("admin-sidebar-colapsado")).toBe("1");
  });

  it("restaura la preferencia colapsada desde localStorage al montar", () => {
    localStorage.setItem("admin-sidebar-colapsado", "1");
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(navDesktop().className).toContain("w-16");
    expect(
      within(navDesktop()).getByRole("button", { name: "Expandir barra de navegación" })
    ).toBeInTheDocument();
  });

  it("expandir de nuevo restaura labels y persiste '0'", () => {
    localStorage.setItem("admin-sidebar-colapsado", "1");
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    fireEvent.click(screen.getByRole("button", { name: "Expandir barra de navegación" }));

    expect(navDesktop().className).toContain("w-56");
    expect(localStorage.getItem("admin-sidebar-colapsado")).toBe("0");
  });
});

describe("AdminSidebar — marca en modo colapsado", () => {
  it("colapsado muestra solo el isotipo, sin el nombre de la empresa", () => {
    localStorage.setItem("admin-sidebar-colapsado", "1");
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    const nav = screen.getByRole("navigation", { name: "Navegación del administrador" });
    expect(within(nav).queryByText("Escobar Instalaciones")).toBeNull();
    expect(within(nav).queryByText("Administración")).toBeNull();
    expect(within(nav).getByRole("link", { name: "Escobar Instalaciones — Dashboard" })).toBeInTheDocument();
  });

  it("expandido conserva nombre y contexto", () => {
    localStorage.clear();
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    const nav = screen.getByRole("navigation", { name: "Navegación del administrador" });
    expect(within(nav).getByText("Escobar Instalaciones")).toBeInTheDocument();
    expect(within(nav).getByText("Administración")).toBeInTheDocument();
  });
});

describe("AdminSidebar — sección Tesorería", () => {
  beforeEach(() => {
    pathname = "/admin/dashboard";
    localStorage.clear();
  });

  function hrefsDeSeccion(id: string): string[] {
    const lista = document.getElementById(`nav-section-${id}`);
    if (!lista) throw new Error(`No existe la sección ${id}`);
    return within(lista)
      .getAllByRole("link")
      .map((l) => l.getAttribute("href") ?? "");
  }

  it("agrupa el módulo de plata completo bajo un único toggle", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(within(navDesktop()).getByRole("button", { name: /Tesorería/ })).toBeInTheDocument();
    expect(hrefsDeSeccion("tesoreria")).toEqual([
      "/admin/morosidad",
      "/admin/pagos",
      "/admin/conciliacion",
      "/admin/tesoreria",
      "/admin/facturacion",
    ]);
  });

  it("Clientes deja de mezclar plata: padrón, catálogo comercial, tienda y mensajería", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(hrefsDeSeccion("clientes")).toEqual([
      "/admin/clientes",
      "/admin/cuentas",
      "/admin/servicios",
      "/admin/productos",
      "/admin/pedidos",
      "/admin/mensajeria",
    ]);
  });

  it("el badge de pedidos cuenta las ventas cobradas que esperan preparación", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" pedidosPendientes={3} />);
    const lista = document.getElementById("nav-section-clientes")!;
    const link = within(lista)
      .getAllByRole("link")
      .find((l) => l.getAttribute("href") === "/admin/pedidos");
    expect(link).toHaveTextContent("Pedidos");
    expect(link).toHaveTextContent("3");
  });

  it("sin ventas por preparar el item de pedidos no muestra badge", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" pedidosPendientes={0} />);
    const lista = document.getElementById("nav-section-clientes")!;
    const link = within(lista)
      .getAllByRole("link")
      .find((l) => l.getAttribute("href") === "/admin/pedidos");
    expect(link).toHaveTextContent("Pedidos");
    expect(link).not.toHaveTextContent("0");
  });

  it("entrar directo a pedidos abre la sección Clientes", () => {
    pathname = "/admin/pedidos";
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(
      within(navDesktop()).getByRole("button", { name: /Clientes/ })
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("colapsado, el badge de pedidos viaja en el label accesible", () => {
    localStorage.setItem("admin-sidebar-colapsado", "1");
    render(<AdminSidebar nombreAdmin="Ramiro" pedidosPendientes={4} />);
    expect(
      within(navDesktop()).getByRole("link", { name: "Pedidos (4)" })
    ).toHaveAttribute("title", "Pedidos (4)");
  });

  it("el badge de productos cuenta los que necesitan reposición", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" stockBajo={5} />);
    const lista = document.getElementById("nav-section-clientes")!;
    const link = within(lista)
      .getAllByRole("link")
      .find((l) => l.getAttribute("href") === "/admin/productos");
    expect(link).toHaveTextContent("Productos");
    expect(link).toHaveTextContent("5");
  });

  it("sin faltantes el item de productos no muestra badge", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" stockBajo={0} />);
    const lista = document.getElementById("nav-section-clientes")!;
    const link = within(lista)
      .getAllByRole("link")
      .find((l) => l.getAttribute("href") === "/admin/productos");
    expect(link).toHaveTextContent("Productos");
    expect(link).not.toHaveTextContent("0");
  });

  it("entrar directo a productos abre la sección Clientes", () => {
    pathname = "/admin/productos";
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(
      within(navDesktop()).getByRole("button", { name: /Clientes/ })
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("colapsado, el badge de productos viaja en el label accesible", () => {
    localStorage.setItem("admin-sidebar-colapsado", "1");
    render(<AdminSidebar nombreAdmin="Ramiro" stockBajo={2} />);
    expect(
      within(navDesktop()).getByRole("link", { name: "Productos (2)" })
    ).toHaveAttribute("title", "Productos (2)");
  });

  it("el badge de servicios cuenta las solicitudes que esperan confirmación", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" serviciosSolicitados={2} />);
    const lista = document.getElementById("nav-section-clientes")!;
    const link = within(lista)
      .getAllByRole("link")
      .find((l) => l.getAttribute("href") === "/admin/servicios");
    expect(link).toHaveTextContent("Servicios");
    expect(link).toHaveTextContent("2");
  });

  it("entrar directo a servicios abre la sección Clientes", () => {
    pathname = "/admin/servicios";
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(
      within(navDesktop()).getByRole("button", { name: /Clientes/ })
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("el badge de morosidad viaja con el item a su nueva sección", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" cuentasEnMora={4} />);
    const lista = document.getElementById("nav-section-tesoreria")!;
    const link = within(lista)
      .getAllByRole("link")
      .find((l) => l.getAttribute("href") === "/admin/morosidad");
    expect(link).toBeDefined();
    expect(link).toHaveTextContent("Morosidad");
    expect(link).toHaveTextContent("4");
  });

  it("entrar directo a una ruta de tesorería abre la sección", () => {
    pathname = "/admin/tesoreria";
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(
      within(navDesktop()).getByRole("button", { name: /Tesorería/ })
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("conciliación también resuelve a la sección Tesorería", () => {
    pathname = "/admin/conciliacion";
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(
      within(navDesktop()).getByRole("button", { name: /Tesorería/ })
    ).toHaveAttribute("aria-expanded", "true");
  });
});

describe("AdminSidebar — sección Sistema", () => {
  beforeEach(() => {
    pathname = "/admin/dashboard";
    localStorage.clear();
  });

  function hrefsDeSistema(): string[] {
    const lista = document.getElementById("nav-section-sistema");
    if (!lista) throw new Error("No existe la sección sistema");
    return within(lista)
      .getAllByRole("link")
      .map((l) => l.getAttribute("href") ?? "");
  }

  it("el padrón queda al lado de Higienizar BD, entre las herramientas de datos", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(hrefsDeSistema()).toEqual([
      "/admin/configuracion",
      "/admin/sync-softguard",
      "/admin/importar",
      "/admin/higienizar",
      "/admin/padron",
      "/admin/auditoria",
    ]);
  });

  it("el padrón NO lleva badge: un contador roto tira abajo todo /admin", () => {
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    const lista = document.getElementById("nav-section-sistema")!;
    const link = within(lista)
      .getAllByRole("link")
      .find((l) => l.getAttribute("href") === "/admin/padron");
    expect(link).toHaveTextContent("Padrón");
    // Sin badge no hay ningún dígito colgando del item.
    expect(link?.textContent).toBe("Padrón");
  });

  it("entrar directo al padrón abre la sección Sistema", () => {
    pathname = "/admin/padron";
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(
      within(navDesktop()).getByRole("button", { name: /Sistema/ })
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("colapsado, el padrón viaja con su label accesible y sin contador", () => {
    localStorage.setItem("admin-sidebar-colapsado", "1");
    render(<AdminSidebar nombreAdmin="Ramiro" />);
    expect(within(navDesktop()).getByRole("link", { name: "Padrón" })).toHaveAttribute("title", "Padrón");
  });
});
