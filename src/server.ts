import fastify from "fastify";
import cors from "@fastify/cors";
import { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { NodePgDatabase } from "drizzle-orm/node-postgres";
import drizzlePlugin from "./plugins/drizzle";
import rateLimit from "@fastify/rate-limit";
import authPlugin from "./plugins/auth";
import { authRoutes } from "./routes/auth.routes";
import { activityRoutes } from "./routes/activity.routes";
import { dashboardUsersRoutes } from "./routes/dashboardUsers.routes";
import { healthRoutes } from "./routes/health.routes";
import { dashboardRoutes } from "./routes/dashboard.routes";
import { usersRoutes } from "./routes/users.routes";
import { classroomRoutes } from "./routes/classroom.routes";
import { teacherRoutes } from "./routes/teacher.routes";
import { studentRoutes } from "./routes/student.routes";
import { watchtimeRoutes } from "./routes/watchtime.routes";
import { leaderboardRoutes } from "./routes/leaderboard.routes";
import { dataPointRoutes } from "./routes/dataPoint.routes";
import { dataUserRoutes } from "./routes/dataUser.routes";
import { testAccountsRoutes } from "./routes/testAccounts.routes";
import { curriculumsRoutes } from "./routes/curriculums.routes";

declare module "fastify" {
  interface FastifyInstance {
    db: NodePgDatabase;
  }
}

export async function buildServer() {
  const app = fastify({
    pluginTimeout: 60000,
    // nginx on the same box proxies to us; trust its X-Forwarded-For only.
    trustProxy: "loopback",
    logger: {
      transport: {
        target: "pino-pretty",
        options: {
          colorize: true,
          translateTime: "SYS:HH:MM:ss.l",
          messageFormat:
            "{req.method} {req.url} {res.statusCode} — {msg} [{responseTime}ms]",
          ignore: "req,res,pid,hostname,responseTime",
        },
      },
    },
  }).withTypeProvider<TypeBoxTypeProvider>();

  await app.register(cors, {
    origin: true,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  });

  await app.register(drizzlePlugin, {
    url: process.env.DATABASE_URL!,
    poolConfig: {
      options: "--search_path=nodeapi",
    },
  });

  // Only routes that opt in (login) are rate limited; preHandler so the body is parsed.
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  await app.register(authPlugin);

  app.register(healthRoutes);
  app.register(authRoutes, { prefix: "/api" });
  app.register(activityRoutes, { prefix: "/api" });
  app.register(dashboardUsersRoutes, { prefix: "/api" });

  app.register(dashboardRoutes, { prefix: "/api" });
  app.register(usersRoutes, { prefix: "/api" });
  app.register(classroomRoutes, { prefix: "/api" });
  app.register(teacherRoutes, { prefix: "/api" });
  app.register(studentRoutes, { prefix: "/api" });
  app.register(watchtimeRoutes, { prefix: "/api" });
  app.register(leaderboardRoutes, { prefix: "/api" });
  app.register(dataPointRoutes, { prefix: "/api" });
  app.register(dataUserRoutes, { prefix: "/api" });
  app.register(testAccountsRoutes, { prefix: "/api" });
  app.register(curriculumsRoutes, { prefix: "/api" });

  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send({
      success: false,
      error: `Route ${request.url} not found`,
      code: 404,
    });
  });

  app.setErrorHandler((error: unknown, _request, reply) => {
    const err = error as { statusCode?: number; message?: string };
    const statusCode = err.statusCode ?? 500;
    reply.status(statusCode).send({
      success: false,
      error: err.message ?? "Internal Server Error",
      code: statusCode,
    });
  });

  return app;
}
