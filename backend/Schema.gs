/**
 * Schema.gs — Oakcraft IMS database definition.
 *
 * This file is the SINGLE source of truth for the spreadsheet structure.
 * Setup.gs builds every tab from here, and Db.gs reads/writes columns by
 * HEADER NAME (never by position), so a column can be moved in the sheet
 * without breaking the application.
 *
 * Rules enforced across the schema:
 *   - Every record carries its own unique ID. Row numbers are never identifiers.
 *   - Headers are kept separate from line details.
 *   - Stock_Ledger is the only source of truth for stock.
 *     Stock_Snapshot is a derived cache, rebuilt by the backend.
 *   - Financial and stock records are never deleted, only reversed.
 */

/** Movement types allowed in Stock_Ledger. */
var MOVEMENT_TYPES = {
  OPENING:            { label: 'Opening',             direction: 'IN'  },
  PURCHASE:           { label: 'Purchase',            direction: 'IN'  },
  PURCHASE_RETURN:    { label: 'Purchase Return',     direction: 'OUT' },
  SALES:              { label: 'Sales',               direction: 'OUT' },
  SALES_RETURN:       { label: 'Sales Return',        direction: 'IN'  },
  ISSUE_PRODUCTION:   { label: 'Issue to Production', direction: 'OUT' },
  PRODUCTION_RECEIPT: { label: 'Production Receipt',  direction: 'IN'  },
  ADJUSTMENT_IN:      { label: 'Adjustment In',       direction: 'IN'  },
  ADJUSTMENT_OUT:     { label: 'Adjustment Out',      direction: 'OUT' },
  TRANSFER_IN:        { label: 'Transfer In',         direction: 'IN'  },
  TRANSFER_OUT:       { label: 'Transfer Out',        direction: 'OUT' },
  DAMAGE:             { label: 'Damage',              direction: 'OUT' }
};

/**
 * Roles. Permissions are resolved server-side in Auth.gs.
 *
 * A role says what KIND of action a person may take. It does not say WHICH
 * stock they may take it on: that is the Modules column on User_Master, read
 * through MODULES in Auth.gs. The two are separate because the Store clerk, the
 * Production clerk and the Import clerk do the same things, to different goods.
 */
var ROLES = ['Admin', 'Manager', 'Purchase Operator', 'Sales Operator', 'Inventory Operator', 'Read Only'];

/** ID prefixes. Counters live in the Settings tab. */
var ID_PREFIX = {
  User_Master:             'USR',
  Locations:               'LOC',
  Item_Master:             'ITM',
  Vendor_Master:           'VEN',
  Customer_Master:         'CUS',
  Purchase_Header:         'PUR',
  Purchase_Details:        'PUL',
  Sales_Header:            'SAL',
  Sales_Details:           'SAL',
  Purchase_Return_Header:  'PRT',
  Purchase_Return_Details: 'PRL',
  Sales_Return_Header:     'SRT',
  Sales_Return_Details:    'SRL',
  Stock_Ledger:            'LED',
  Stock_Adjustments:       'ADJ',
  Stock_Transfers:         'TRF',
  Payments:                'PAY',
  Receipts:                'RCP',
  Documents:               'DOC',
  Audit_Log:               'LOG',
  Batch:                   'BAT'
};

/**
 * Tab definitions, in the order they are created.
 * freeze: number of header rows to freeze.
 * key:    the column holding the record's unique ID.
 */
var SCHEMA = {

  /* ---------------- SYSTEM & MASTERS ---------------- */

  Settings: {
    key: 'Key',
    freeze: 1,
    columns: ['Key', 'Value', 'Description', 'Modified By', 'Modified At']
  },

  User_Master: {
    key: 'User ID',
    freeze: 1,
    columns: [
      'User ID', 'Name', 'Email', 'Role', 'Modules', 'Phone', 'Status',
      'Created By', 'Created At', 'Modified By', 'Modified At'
    ]
  },

  OTP_Log: {
    key: 'OTP ID',
    freeze: 1,
    columns: ['OTP ID', 'Email', 'OTP Hash', 'Expiry', 'Used', 'Attempts', 'Requested At', 'User Agent']
  },

  Locations: {
    key: 'Location ID',
    freeze: 1,
    columns: ['Location ID', 'Location Name', 'Type', 'Address', 'Status', 'Created At']
  },

  Item_Master: {
    key: 'Item ID',
    freeze: 1,
    columns: [
      'Item ID', 'Item Code', 'SKU', 'Item Name', 'Barcode',
      'Item Type', 'Category', 'Sub Category', 'Brand', 'Description', 'UOM',
      'HSN Code', 'GST Rate', 'Purchase Rate', 'Sales Rate',
      'Min Stock', 'Max Stock', 'Reorder Level',
      'Avg Daily Consumption', 'Lead Time Days', 'Safety Factor',
      'Opening Stock', 'Opening Rate', 'Opening Date',
      'Image URL', 'Status',
      'Created By', 'Created At', 'Modified By', 'Modified At'
    ]
  },

  Vendor_Master: {
    key: 'Vendor ID',
    freeze: 1,
    columns: [
      'Vendor ID', 'Vendor Name', 'Contact Person', 'Mobile', 'Email',
      'Address', 'City', 'State', 'State Code', 'Pincode', 'GSTIN',
      'Opening Balance', 'Payment Terms', 'Status',
      'Created By', 'Created At', 'Modified By', 'Modified At'
    ]
  },

  Customer_Master: {
    key: 'Customer ID',
    freeze: 1,
    columns: [
      'Customer ID', 'Customer Name', 'Contact Person', 'Mobile', 'Email',
      'Billing Address', 'Shipping Address', 'City', 'State', 'State Code',
      'Pincode', 'GSTIN', 'Opening Balance', 'Credit Limit', 'Payment Terms', 'Status',
      'Created By', 'Created At', 'Modified By', 'Modified At'
    ]
  },

  /* ---------------- PURCHASE ---------------- */

  Purchase_Header: {
    key: 'Purchase ID',
    freeze: 1,
    columns: [
      'Purchase ID', 'Batch ID', 'Purchase Type',
      'Vendor ID', 'Vendor Name', 'Purchase Date',
      'Invoice Number', 'Invoice Date',
      'Sub Total', 'Discount Amount', 'Taxable Amount',
      'CGST Amount', 'SGST Amount', 'IGST Amount',
      'Additional Charges', 'Round Off', 'Grand Total',
      'Payment Status', 'Paid Amount', 'Balance Amount',
      'Invoice File ID', 'Invoice File URL',
      'Remarks', 'Status', 'Idempotency Key',
      'Created By', 'Created At', 'Modified By', 'Modified At'
    ]
  },

  Purchase_Details: {
    key: 'Line ID',
    freeze: 1,
    columns: [
      'Line ID', 'Purchase ID', 'Batch ID', 'Line No',
      'Item ID', 'Item Code', 'Item Name', 'Description',
      'Quantity', 'UOM', 'Rate',
      'Discount Percent', 'Discount Amount', 'Taxable Value',
      'GST Rate', 'CGST Amount', 'SGST Amount', 'IGST Amount',
      'Line Total', 'Remarks', 'Created At'
    ]
  },

  /* ---------------- SALES ---------------- */

  Sales_Header: {
    key: 'Sales ID',
    freeze: 1,
    columns: [
      'Sales ID', 'Batch ID',
      'Customer ID', 'Customer Name', 'Sales Date',
      'Invoice Number', 'Invoice Date',
      'Sub Total', 'Discount Amount', 'Taxable Amount',
      'CGST Amount', 'SGST Amount', 'IGST Amount',
      'Additional Charges', 'Round Off', 'Grand Total',
      'Payment Status', 'Received Amount', 'Balance Amount', 'Salesperson',
      'Invoice File ID', 'Invoice File URL',
      'Remarks', 'Status', 'Idempotency Key',
      'Created By', 'Created At', 'Modified By', 'Modified At'
    ]
  },

  Sales_Details: {
    key: 'Line ID',
    freeze: 1,
    columns: [
      'Line ID', 'Sales ID', 'Batch ID', 'Line No',
      'Item ID', 'Item Code', 'Item Name', 'Description',
      'Quantity', 'UOM', 'Rate',
      'Discount Percent', 'Discount Amount', 'Taxable Value',
      'GST Rate', 'CGST Amount', 'SGST Amount', 'IGST Amount',
      'Line Total', 'Remarks', 'Created At'
    ]
  },

  /* ---------------- RETURNS ---------------- */

  Purchase_Return_Header: {
    key: 'Return ID',
    freeze: 1,
    columns: [
      'Return ID', 'Batch ID', 'Vendor ID', 'Vendor Name', 'Return Date',
      'Original Purchase ID', 'Debit Note Number',
      'Sub Total', 'Discount Amount', 'Taxable Amount',
      'CGST Amount', 'SGST Amount', 'IGST Amount', 'Grand Total',
      'Reason', 'Document File ID', 'Document File URL',
      'Remarks', 'Status', 'Idempotency Key', 'Created By', 'Created At'
    ]
  },

  Purchase_Return_Details: {
    key: 'Line ID',
    freeze: 1,
    columns: [
      'Line ID', 'Return ID', 'Batch ID', 'Line No',
      'Item ID', 'Item Code', 'Item Name', 'Original Line ID',
      'Quantity', 'UOM', 'Rate', 'Taxable Value', 'GST Rate', 'Line Total',
      'Reason', 'Created At'
    ]
  },

  Sales_Return_Header: {
    key: 'Return ID',
    freeze: 1,
    columns: [
      'Return ID', 'Batch ID', 'Customer ID', 'Customer Name', 'Return Date',
      'Original Sales ID', 'Credit Note Number',
      'Sub Total', 'Discount Amount', 'Taxable Amount',
      'CGST Amount', 'SGST Amount', 'IGST Amount', 'Grand Total',
      'Reason', 'Document File ID', 'Document File URL',
      'Remarks', 'Status', 'Idempotency Key', 'Created By', 'Created At'
    ]
  },

  Sales_Return_Details: {
    key: 'Line ID',
    freeze: 1,
    columns: [
      'Line ID', 'Return ID', 'Batch ID', 'Line No',
      'Item ID', 'Item Code', 'Item Name', 'Original Line ID',
      'Quantity', 'UOM', 'Rate', 'Taxable Value', 'GST Rate', 'Line Total',
      'Condition', 'Reason', 'Created At'
    ]
  },

  /* ---------------- STOCK ---------------- */

  /**
   * The ledger. Every single stock movement in the business lands here,
   * exactly once, with a traceable source document.
   */
  Stock_Ledger: {
    key: 'Ledger ID',
    freeze: 1,
    columns: [
      'Ledger ID', 'Txn Date', 'Entry Time',
      'Item ID', 'Item Code', 'Item Name',
      'Movement Type', 'Direction', 'Quantity', 'Rate', 'Value',
      'Location ID',
      'Party Type', 'Party ID', 'Party Name', 'Issued To',
      'Source Doc Type', 'Source Doc ID', 'Source Line ID', 'Batch ID',
      'Remarks', 'Status', 'Reversal Of', 'Created By', 'Created At'
    ]
  },

  /** Derived cache of Stock_Ledger. Never edit by hand. */
  Stock_Snapshot: {
    key: 'Item ID',
    freeze: 1,
    columns: [
      'Item ID', 'Item Code', 'Item Name', 'Item Type', 'Category', 'UOM',
      'Opening Stock', 'Total In', 'Total Out', 'Current Stock',
      'Reserved Stock', 'Available Stock', 'Damaged Stock',
      'Avg Rate', 'Stock Value',
      'Min Stock', 'Max Stock', 'Reorder Level',
      'Last In Date', 'Last Out Date', 'Stock Status', 'Updated At'
    ]
  },

  Stock_Adjustments: {
    key: 'Adjustment ID',
    freeze: 1,
    columns: [
      'Adjustment ID', 'Adjustment Date', 'Item ID', 'Item Code', 'Item Name',
      'Adjustment Type', 'Quantity', 'Rate', 'Location ID',
      'Reason', 'Document File URL', 'Approved By', 'Status', 'Created By', 'Created At'
    ]
  },

  Stock_Transfers: {
    key: 'Transfer ID',
    freeze: 1,
    columns: [
      'Transfer ID', 'Transfer Date', 'Item ID', 'Item Code', 'Item Name',
      'From Location', 'To Location', 'Quantity', 'Remarks',
      'Status', 'Created By', 'Created At'
    ]
  },

  /* ---------------- FINANCE ---------------- */

  Payments: {
    key: 'Payment ID',
    freeze: 1,
    columns: [
      'Payment ID', 'Payment Date', 'Vendor ID', 'Vendor Name',
      'Payment Mode', 'Amount', 'Against Purchase ID', 'Reference Number',
      'Document File URL', 'Remarks', 'Status', 'Created By', 'Created At'
    ]
  },

  Receipts: {
    key: 'Receipt ID',
    freeze: 1,
    columns: [
      'Receipt ID', 'Receipt Date', 'Customer ID', 'Customer Name',
      'Payment Mode', 'Amount', 'Against Sales ID', 'Reference Number',
      'Document File URL', 'Remarks', 'Status', 'Created By', 'Created At'
    ]
  },

  /* ---------------- SYSTEM LOGS ---------------- */

  Documents: {
    key: 'Doc ID',
    freeze: 1,
    columns: [
      'Doc ID', 'Doc Type', 'Linked Entity', 'Linked ID',
      'Party Type', 'Party ID', 'File Name', 'Drive File ID', 'Drive URL',
      'Mime Type', 'File Size', 'Financial Year', 'Uploaded By', 'Uploaded At'
    ]
  },

  Audit_Log: {
    key: 'Log ID',
    freeze: 1,
    columns: ['Log ID', 'Timestamp', 'User Email', 'Action', 'Entity', 'Entity ID', 'Before', 'After', 'Source']
  },

  /** Guards against double submission when a request is retried. */
  Idempotency_Keys: {
    key: 'Key',
    freeze: 1,
    columns: ['Key', 'Batch ID', 'Entity', 'Status', 'Result', 'Created At', 'Completed At']
  }
};

/** Default rows written into Settings on first setup. No business data. */
var DEFAULT_SETTINGS = [
  ['COMPANY_NAME',        'Oakcraft Furniture',  'Shown on screen and on printed documents'],
  ['COMPANY_ADDRESS',     '',                    'Printed on reports and invoices'],
  ['COMPANY_GSTIN',       '',                    'Used to decide CGST+SGST vs IGST'],
  ['COMPANY_STATE',       '',                    'Home state, e.g. Delhi'],
  ['COMPANY_STATE_CODE',  '',                    'GST state code, e.g. 07'],
  ['FINANCIAL_YEAR',      '',                    'Active financial year, e.g. 2026-27'],
  ['DRIVE_ROOT_FOLDER_ID', '',                   'Drive folder where invoices are stored. Blank = created on first upload'],
  ['VALUATION_METHOD',    'WEIGHTED_AVERAGE',    'WEIGHTED_AVERAGE | FIFO | LAST_PURCHASE_RATE'],
  ['ALLOW_NEGATIVE_STOCK', 'FALSE',              'TRUE lets stock go below zero. Keep FALSE.'],
  ['DEFAULT_LOCATION',    'MAIN',                'Location used when none is chosen'],
  ['DEFAULT_ITEM_TYPE',   'Finished Goods',      'What an item with a blank Item Type counts as. Raw Material | Finished Goods'],
  ['OTP_DIGITS',          '4',                   'Digits in a sign-in code, 4 to 8'],
  ['OTP_VALIDITY_MINUTES', '10',                 'How long a login OTP stays valid'],
  ['OTP_MAX_ATTEMPTS',    '5',                   'Wrong OTP tries before the code is burnt'],
  ['SESSION_HOURS',       '48',                  'How long a login session lasts'],
  ['SNAPSHOT_REBUILD',    'AFTER_WRITE',         'AFTER_WRITE | SCHEDULED'],
  ['LEGACY_RAW_TAB',      'Legacy_Raw_Import',   'Tab in THIS spreadsheet holding the copied old raw material register. Read by Import.gs'],
  ['LEGACY_RATE_TAB',     'Opening_Rates',       'Tab holding hand-entered opening rates for that import. Blank rate = no rate'],
  ['PAGE_SIZE',           '50',                  'Default rows per page in tables']
];

/** Default locations created on first setup. */
var DEFAULT_LOCATIONS = [
  ['MAIN', 'Main Store', 'Store', '', 'Active']
];
