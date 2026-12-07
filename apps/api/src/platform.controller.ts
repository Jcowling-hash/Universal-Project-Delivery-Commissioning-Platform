import { Controller, Get, Inject } from "@nestjs/common";
import type { ModuleDescriptor, ModuleRegistry } from "@platform/core";
import { MODULE_REGISTRY } from "./registry.provider.js";

@Controller()
export class PlatformController {
  constructor(@Inject(MODULE_REGISTRY) private readonly registry: ModuleRegistry) {}

  @Get("health")
  health(): { status: "ok" } {
    return { status: "ok" };
  }

  @Get("modules")
  modules(): readonly ModuleDescriptor[] {
    return this.registry.list();
  }
}
