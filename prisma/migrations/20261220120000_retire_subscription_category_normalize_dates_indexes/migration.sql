-- Retire Subscription table and ShoppingListItem.category without rebuilding
-- tables (preserving CHECK constraints and checkVersion triggers), normalize
-- legacy integer epoch-ms MealPlan.weekStart / Meal.date values to Prisma
-- libSQL's ISO-8601 UTC text format, drop redundant/unused indexes, and add
-- missing FK and expiry/prune indexes.

DROP TABLE IF EXISTS "Subscription";

ALTER TABLE "ShoppingListItem" DROP COLUMN "category";

-- If an integer-epoch MealPlan converts to the same weekStart as an existing
-- text MealPlan for the same household, repoint its Meals onto the text plan
-- and delete the integer twin before updating so UNIQUE("householdId",
-- "weekStart") holds.
UPDATE "Meal"
SET "mealPlanId" = (
    SELECT "textPlan"."id"
    FROM "MealPlan" AS "intPlan"
    JOIN "MealPlan" AS "textPlan"
      ON "textPlan"."householdId" = "intPlan"."householdId"
     AND typeof("textPlan"."weekStart") = 'text'
     AND "textPlan"."weekStart" = strftime('%Y-%m-%dT%H:%M:%f+00:00', "intPlan"."weekStart" / 1000.0, 'unixepoch')
    WHERE "intPlan"."id" = "Meal"."mealPlanId"
      AND typeof("intPlan"."weekStart") = 'integer'
)
WHERE "mealPlanId" IN (
    SELECT "intPlan"."id"
    FROM "MealPlan" AS "intPlan"
    JOIN "MealPlan" AS "textPlan"
      ON "textPlan"."householdId" = "intPlan"."householdId"
     AND typeof("textPlan"."weekStart") = 'text'
     AND "textPlan"."weekStart" = strftime('%Y-%m-%dT%H:%M:%f+00:00', "intPlan"."weekStart" / 1000.0, 'unixepoch')
    WHERE typeof("intPlan"."weekStart") = 'integer'
);

DELETE FROM "MealPlan"
WHERE typeof("weekStart") = 'integer'
  AND EXISTS (
      SELECT 1
      FROM "MealPlan" AS "textPlan"
      WHERE "textPlan"."householdId" = "MealPlan"."householdId"
        AND typeof("textPlan"."weekStart") = 'text'
        AND "textPlan"."weekStart" = strftime('%Y-%m-%dT%H:%M:%f+00:00', "MealPlan"."weekStart" / 1000.0, 'unixepoch')
  );

UPDATE "MealPlan"
SET "weekStart" = strftime('%Y-%m-%dT%H:%M:%f+00:00', "weekStart" / 1000.0, 'unixepoch')
WHERE typeof("weekStart") = 'integer';

UPDATE "Meal"
SET "date" = strftime('%Y-%m-%dT%H:%M:%f+00:00', "date" / 1000.0, 'unixepoch')
WHERE typeof("date") = 'integer';

DROP INDEX IF EXISTS "HouseholdMember_householdId_idx";
DROP INDEX IF EXISTS "ShoppingListItem_listId_idx";
DROP INDEX IF EXISTS "Recipe_householdId_idx";
DROP INDEX IF EXISTS "HouseholdEvent_householdId_userId_idx";
DROP INDEX IF EXISTS "HouseholdEvent_householdId_type_createdAt_idx";

CREATE INDEX "Ingredient_linkedRecipeId_idx" ON "Ingredient"("linkedRecipeId");
CREATE INDEX "HouseholdInvite_createdById_idx" ON "HouseholdInvite"("createdById");
CREATE INDEX "HouseholdEvent_userId_idx" ON "HouseholdEvent"("userId");
CREATE INDEX "Session_expirationDate_idx" ON "Session"("expirationDate");
CREATE INDEX "Verification_expiresAt_idx" ON "Verification"("expiresAt");
CREATE INDEX "EmailCode_expiresAt_idx" ON "EmailCode"("expiresAt");
CREATE INDEX "UsageEvent_createdAt_idx" ON "UsageEvent"("createdAt");
