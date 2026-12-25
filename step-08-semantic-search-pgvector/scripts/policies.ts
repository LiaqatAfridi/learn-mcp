/**
 * Sales policies for the two step-08 companies. One numbered rule per line,
 * with a fixed header so line numbers are stable and every answer can cite
 * document and line (book lesson 19.15). The shared company's discount limit
 * is deliberately lower than the enterprise company's.
 */
export const SHARED_ORG = "step08-shared-co-test";
export const ENTERPRISE_ORG = "step08-enterprise-co-test";

export type PolicyDocument = {
	orgId: string;
	documentId: string;
	title: string;
	file: string;
	content: string;
};

function doc(documentId: string, title: string, rules: string[]): string {
	return [
		`# ${title}`,
		"",
		"Owner: Stockroom Policy Owner",
		"",
		...rules.map((rule, i) => `${i + 1}. ${rule}`),
	].join("\n");
}

export const POLICY_DOCUMENTS: PolicyDocument[] = [
	{
		orgId: SHARED_ORG,
		documentId: "discounts",
		title: "Discount policy",
		file: "discounts.md",
		content: doc("discounts", "Discount policy", [
			"New customers may receive a first-order discount of at most 10 percent.",
			"Any discount above 10 percent needs written approval from the sales director.",
			"Volume orders of more than 500 units qualify for a 15 percent rebate after the invoice is paid.",
			"Seasonal promotions are capped at 12 percent and must be recorded on the order.",
			"Discounts cannot be combined with the volume rebate on the same order.",
		]),
	},
	{
		orgId: SHARED_ORG,
		documentId: "returns",
		title: "Returns and refunds",
		file: "returns.md",
		content: doc("returns", "Returns and refunds", [
			"Unopened items may be returned within 30 days of delivery for a full refund.",
			"Opened items may be returned within 14 days only when they are defective or damaged in transit.",
			"Refunds for returned items are issued to the original payment method within five business days.",
			"Return shipping is paid by the customer unless the item was defective or shipped in error.",
			"Perishable food and cold-chain items cannot be returned once delivered.",
		]),
	},
	{
		orgId: SHARED_ORG,
		documentId: "credit_terms",
		title: "Credit terms",
		file: "credit_terms.md",
		content: doc("credit_terms", "Credit terms", [
			"Approved business customers receive net 30 payment terms from the invoice date.",
			"A first order from a new business customer is payable on receipt, not on credit.",
			"Late payments accrue interest of 1.5 percent per month after the due date.",
			"Credit limits above five thousand dollars require the finance lead's written sign-off.",
			"Orders are placed on hold when an invoice is more than 45 days overdue.",
		]),
	},
	{
		orgId: ENTERPRISE_ORG,
		documentId: "discounts",
		title: "Discount policy",
		file: "discounts.md",
		content: doc("discounts", "Discount policy", [
			"New customers may receive a first-order discount of at most 20 percent.",
			"Any discount above 20 percent needs written approval from the account executive.",
			"Volume orders of more than 500 units qualify for a 25 percent rebate after the invoice is paid.",
			"Seasonal promotions may reach 18 percent when agreed in the annual account plan.",
			"A volume rebate may be combined with a first-order discount if the account executive approves it.",
		]),
	},
	{
		orgId: ENTERPRISE_ORG,
		documentId: "returns",
		title: "Returns and refunds",
		file: "returns.md",
		content: doc("returns", "Returns and refunds", [
			"Unopened items may be returned within 60 days of delivery for a full refund.",
			"Opened items may be returned within 30 days when they do not meet the written specification.",
			"Refunds for returned items are issued within ten business days of inspection.",
			"Return shipping is paid by Stockroom for all defective items and for orders above one thousand dollars.",
			"Cold-chain items with a broken temperature seal are replaced at no charge without a return.",
		]),
	},
	{
		orgId: ENTERPRISE_ORG,
		documentId: "credit_terms",
		title: "Credit terms",
		file: "credit_terms.md",
		content: doc("credit_terms", "Credit terms", [
			"Approved enterprise customers receive net 45 payment terms from the invoice date.",
			"A first order from a new enterprise customer may receive net 30 terms after a credit check.",
			"Late payments accrue interest of 1 percent per month after the due date.",
			"Credit limits above twenty thousand dollars require the controller's written sign-off.",
			"Orders are placed on hold when an invoice is more than 60 days overdue.",
		]),
	},
];
