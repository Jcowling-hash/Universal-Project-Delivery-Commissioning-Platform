import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { AppModule } from "./app.module.js";
import { PlatformController } from "./platform.controller.js";

describe("PlatformController", () => {
  it("reports health and the registered modules", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const controller = moduleRef.get(PlatformController);
    expect(controller.health()).toEqual({ status: "ok" });
    expect(controller.modules().map((m) => m.key)).toEqual(["assets", "documents", "inspections", "systems"]);
  });
});
