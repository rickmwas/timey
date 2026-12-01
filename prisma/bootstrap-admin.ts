import { hash } from "bcryptjs";
import { PrismaClient, Role, UserStatus } from "@prisma/client";

const prisma = new PrismaClient();

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

async function main() {
  const email = requireEnv("BOOTSTRAP_ADMIN_EMAIL").toLowerCase();
  const institutionalId = requireEnv("BOOTSTRAP_ADMIN_ID");
  const fullName = process.env.BOOTSTRAP_ADMIN_NAME?.trim() || "System Administrator";
  const password = requireEnv("BOOTSTRAP_ADMIN_PASSWORD");

  if (password.length < 12) {
    throw new Error("BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters");
  }

  const passwordHash = await hash(password, 12);

  const admin = await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      institutionalId,
      fullName,
      passwordHash,
      role: Role.ADMIN,
      status: UserStatus.ACTIVE,
      mustChangePassword: true,
    },
    select: {
      id: true,
      email: true,
      institutionalId: true,
      role: true,
      mustChangePassword: true,
    },
  });

  console.log("Admin account ready:", admin);
}

main()
  .catch((error) => {
    console.error("Admin bootstrap failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
