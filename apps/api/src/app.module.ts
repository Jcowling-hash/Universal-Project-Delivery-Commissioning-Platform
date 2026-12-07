import { Module } from "@nestjs/common";
import { PlatformController } from "./platform.controller.js";
import { buildRegistry, MODULE_REGISTRY } from "./registry.provider.js";

@Module({
  controllers: [PlatformController],
  providers: [{ provide: MODULE_REGISTRY, useFactory: buildRegistry }],
})
export class AppModule {}
