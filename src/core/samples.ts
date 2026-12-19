import type { DigitalProject, HdlSourceFile } from './types';

export interface DigitalSampleDef {
  id: string;
  name: string;
  description: string;
  topModule: string;
  watchedSignals: string[];
  files: HdlSourceFile[];
}

export const DIGITAL_SAMPLES: DigitalSampleDef[] = [
  {
    id: 'traffic_fsm',
    name: '信号機コントローラ FSM',
    description: 'enum 状態機械・タイマー・テストベンチで 3 ビュー連動を体験',
    topModule: 'tb_traffic',
    watchedSignals: [
      'tb_traffic.clk',
      'tb_traffic.rst_n',
      'tb_traffic.ped_req',
      'tb_traffic.u_ctrl.state',
      'tb_traffic.u_ctrl.timer',
      'tb_traffic.ns_light',
      'tb_traffic.ew_light',
    ],
    files: [
      {
        id: 'traffic_pkg',
        name: 'traffic_pkg.sv',
        content: `package traffic_pkg;
  typedef enum logic [1:0] {
    ST_NS_GREEN  = 2'd0,
    ST_NS_YELLOW = 2'd1,
    ST_EW_GREEN  = 2'd2,
    ST_EW_YELLOW = 2'd3
  } light_state_t;

  // Light encoding: 3'b100=Red, 3'b010=Yellow, 3'b001=Green
  localparam logic [2:0] LIGHT_RED    = 3'b100;
  localparam logic [2:0] LIGHT_YELLOW = 3'b010;
  localparam logic [2:0] LIGHT_GREEN  = 3'b001;
endpackage
`,
      },
      {
        id: 'traffic_ctrl',
        name: 'traffic_ctrl.sv',
        content: `module traffic_ctrl import traffic_pkg::*; #(
  parameter int GREEN_CYCLES  = 4,
  parameter int YELLOW_CYCLES = 2
) (
  input  logic       clk,
  input  logic       rst_n,
  input  logic       ped_req,
  output logic [2:0] ns_light,
  output logic [2:0] ew_light
);
  light_state_t state, next_state;
  logic [3:0] timer;
  logic       timer_done;

  assign timer_done =
    (state == ST_NS_GREEN || state == ST_EW_GREEN)
      ? (timer >= GREEN_CYCLES - 1)
      : (timer >= YELLOW_CYCLES - 1);

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      state <= ST_NS_GREEN;
      timer <= 4'd0;
    end else begin
      state <= next_state;
      if (next_state != state)
        timer <= 4'd0;
      else
        timer <= timer + 4'd1;
    end
  end

  always_comb begin
    next_state = state;
    case (state)
      ST_NS_GREEN: begin
        if (timer_done || ped_req)
          next_state = ST_NS_YELLOW;
      end
      ST_NS_YELLOW: begin
        if (timer_done)
          next_state = ST_EW_GREEN;
      end
      ST_EW_GREEN: begin
        if (timer_done)
          next_state = ST_EW_YELLOW;
      end
      ST_EW_YELLOW: begin
        if (timer_done)
          next_state = ST_NS_GREEN;
      end
      default: next_state = ST_NS_GREEN;
    endcase
  end

  always_comb begin
    ns_light = LIGHT_RED;
    ew_light = LIGHT_RED;
    case (state)
      ST_NS_GREEN:  begin ns_light = LIGHT_GREEN;  ew_light = LIGHT_RED;    end
      ST_NS_YELLOW: begin ns_light = LIGHT_YELLOW; ew_light = LIGHT_RED;    end
      ST_EW_GREEN:  begin ns_light = LIGHT_RED;    ew_light = LIGHT_GREEN;  end
      ST_EW_YELLOW: begin ns_light = LIGHT_RED;    ew_light = LIGHT_YELLOW; end
      default:      begin ns_light = LIGHT_RED;    ew_light = LIGHT_RED;    end
    endcase
  end
endmodule
`,
      },
      {
        id: 'tb_traffic',
        name: 'tb_traffic.sv',
        content: `module tb_traffic;
  import traffic_pkg::*;

  logic       clk = 0;
  logic       rst_n = 0;
  logic       ped_req = 0;
  logic [2:0] ns_light;
  logic [2:0] ew_light;

  traffic_ctrl #(
    .GREEN_CYCLES(4),
    .YELLOW_CYCLES(2)
  ) u_ctrl (
    .clk(clk),
    .rst_n(rst_n),
    .ped_req(ped_req),
    .ns_light(ns_light),
    .ew_light(ew_light)
  );

  // 10ns period clock
  always #5 clk = ~clk;

  initial begin
    $display("[t=%0t] Traffic Light Simulation Start", $time);
    #12 rst_n = 1;
    #60;
    $display("[t=%0t] Pedestrian request asserted", $time);
    ped_req = 1;
    #10 ped_req = 0;
    #140;
    $display("[t=%0t] Final NS=%b EW=%b", $time, ns_light, ew_light);
    $finish;
  end
endmodule
`,
      },
    ],
  },
  {
    id: 'alu_pipeline',
    name: '4-bit パイプライン ALU',
    description: '階層モジュール + struct/enum + 2段パイプラインレジスタのデータフロー',
    topModule: 'tb_alu_pipe',
    watchedSignals: [
      'tb_alu_pipe.clk',
      'tb_alu_pipe.rst_n',
      'tb_alu_pipe.op',
      'tb_alu_pipe.a',
      'tb_alu_pipe.b',
      'tb_alu_pipe.u_pipe.u_alu.y',
      'tb_alu_pipe.result',
      'tb_alu_pipe.zero_flag',
    ],
    files: [
      {
        id: 'alu_pkg',
        name: 'alu_pkg.sv',
        content: `package alu_pkg;
  typedef enum logic [1:0] {
    OP_ADD = 2'd0,
    OP_SUB = 2'd1,
    OP_AND = 2'd2,
    OP_XOR = 2'd3
  } alu_op_t;
endpackage
`,
      },
      {
        id: 'alu_core',
        name: 'alu_core.sv',
        content: `module alu_core import alu_pkg::*; (
  input  alu_op_t    op,
  input  logic [3:0] a,
  input  logic [3:0] b,
  output logic [3:0] y,
  output logic       zero
);
  always_comb begin
    case (op)
      OP_ADD:  y = a + b;
      OP_SUB:  y = a - b;
      OP_AND:  y = a & b;
      OP_XOR:  y = a ^ b;
      default: y = 4'd0;
    endcase
  end

  assign zero = (y == 4'd0);
endmodule
`,
      },
      {
        id: 'alu_pipe',
        name: 'alu_pipe.sv',
        content: `module alu_pipe import alu_pkg::*; (
  input  logic       clk,
  input  logic       rst_n,
  input  alu_op_t    op_i,
  input  logic [3:0] a_i,
  input  logic [3:0] b_i,
  output logic [3:0] result_o,
  output logic       zero_o
);
  alu_op_t    op_q;
  logic [3:0] a_q, b_q;
  logic [3:0] alu_y;
  logic       alu_zero;

  // Stage 1: Input capture registers
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      op_q <= OP_ADD;
      a_q  <= 4'd0;
      b_q  <= 4'd0;
    end else begin
      op_q <= op_i;
      a_q  <= a_i;
      b_q  <= b_i;
    end
  end

  // Combinational ALU submodule
  alu_core u_alu (
    .op(op_q),
    .a(a_q),
    .b(b_q),
    .y(alu_y),
    .zero(alu_zero)
  );

  // Stage 2: Output pipeline register
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      result_o <= 4'd0;
      zero_o   <= 1'b1;
    end else begin
      result_o <= alu_y;
      zero_o   <= alu_zero;
    end
  end
endmodule
`,
      },
      {
        id: 'tb_alu_pipe',
        name: 'tb_alu_pipe.sv',
        content: `module tb_alu_pipe;
  import alu_pkg::*;

  logic       clk = 0;
  logic       rst_n = 0;
  alu_op_t    op = OP_ADD;
  logic [3:0] a = 4'd0;
  logic [3:0] b = 4'd0;
  logic [3:0] result;
  logic       zero_flag;

  alu_pipe u_pipe (
    .clk(clk),
    .rst_n(rst_n),
    .op_i(op),
    .a_i(a),
    .b_i(b),
    .result_o(result),
    .zero_o(zero_flag)
  );

  always #5 clk = ~clk;

  initial begin
    #12 rst_n = 1;
    @(posedge clk); op = OP_ADD; a = 4'd5;  b = 4'd3;
    @(posedge clk); op = OP_SUB; a = 4'd9;  b = 4'd9;
    @(posedge clk); op = OP_AND; a = 4'hC;  b = 4'hA;
    @(posedge clk); op = OP_XOR; a = 4'h5;  b = 4'hF;
    repeat (4) begin
      @(posedge clk);
      $display("[t=%0t] op=%s result=0x%h zero=%b", $time, op, result, zero_flag);
    end
    $finish;
  end
endmodule
`,
      },
    ],
  },
  {
    id: 'uart_tx',
    name: 'UART 送信機 (TX)',
    description: 'FSM + ボーレートカウンタ + シフトレジスタによるシリアル通信波形',
    topModule: 'tb_uart_tx',
    watchedSignals: [
      'tb_uart_tx.clk',
      'tb_uart_tx.rst_n',
      'tb_uart_tx.tx_start',
      'tb_uart_tx.tx_data',
      'tb_uart_tx.u_tx.state',
      'tb_uart_tx.u_tx.bit_idx',
      'tb_uart_tx.tx_busy',
      'tb_uart_tx.tx_line',
    ],
    files: [
      {
        id: 'uart_tx',
        name: 'uart_tx.sv',
        content: `module uart_tx #(
  parameter int CLKS_PER_BIT = 2
) (
  input  logic       clk,
  input  logic       rst_n,
  input  logic       tx_start,
  input  logic [7:0] tx_data,
  output logic       tx_line,
  output logic       tx_busy
);
  typedef enum logic [1:0] {
    ST_IDLE  = 2'd0,
    ST_START = 2'd1,
    ST_DATA  = 2'd2,
    ST_STOP  = 2'd3
  } uart_state_t;

  uart_state_t state, next_state;
  logic [3:0]  baud_cnt;
  logic [2:0]  bit_idx;
  logic [7:0]  shift_reg;
  logic        baud_tick;

  assign baud_tick = (baud_cnt == CLKS_PER_BIT - 1);
  assign tx_busy   = (state != ST_IDLE);

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      state     <= ST_IDLE;
      baud_cnt  <= 4'd0;
      bit_idx   <= 3'd0;
      shift_reg <= 8'h00;
      tx_line   <= 1'b1;
    end else begin
      state <= next_state;
      case (state)
        ST_IDLE: begin
          tx_line  <= 1'b1;
          baud_cnt <= 4'd0;
          bit_idx  <= 3'd0;
          if (tx_start)
            shift_reg <= tx_data;
        end
        ST_START: begin
          tx_line <= 1'b0;
          if (baud_tick)
            baud_cnt <= 4'd0;
          else
            baud_cnt <= baud_cnt + 4'd1;
        end
        ST_DATA: begin
          tx_line <= shift_reg[0];
          if (baud_tick) begin
            baud_cnt  <= 4'd0;
            shift_reg <= {1'b0, shift_reg[7:1]};
            bit_idx   <= bit_idx + 3'd1;
          end else begin
            baud_cnt <= baud_cnt + 4'd1;
          end
        end
        ST_STOP: begin
          tx_line <= 1'b1;
          if (baud_tick)
            baud_cnt <= 4'd0;
          else
            baud_cnt <= baud_cnt + 4'd1;
        end
        default: tx_line <= 1'b1;
      endcase
    end
  end

  always_comb begin
    next_state = state;
    case (state)
      ST_IDLE:  if (tx_start) next_state = ST_START;
      ST_START: if (baud_tick) next_state = ST_DATA;
      ST_DATA:  if (baud_tick && bit_idx == 3'd7) next_state = ST_STOP;
      ST_STOP:  if (baud_tick) next_state = ST_IDLE;
      default:  next_state = ST_IDLE;
    endcase
  end
endmodule
`,
      },
      {
        id: 'tb_uart_tx',
        name: 'tb_uart_tx.sv',
        content: `module tb_uart_tx;
  logic       clk = 0;
  logic       rst_n = 0;
  logic       tx_start = 0;
  logic [7:0] tx_data = 8'h00;
  logic       tx_line;
  logic       tx_busy;

  uart_tx #(.CLKS_PER_BIT(2)) u_tx (
    .clk(clk),
    .rst_n(rst_n),
    .tx_start(tx_start),
    .tx_data(tx_data),
    .tx_line(tx_line),
    .tx_busy(tx_busy)
  );

  always #5 clk = ~clk;

  initial begin
    #12 rst_n = 1;
    @(posedge clk);
    tx_data  = 8'hA5;
    tx_start = 1;
    $display("[t=%0t] UART TX start byte=0x%h", $time, tx_data);
    @(posedge clk);
    tx_start = 0;

    repeat (26) @(posedge clk);
    tx_data  = 8'h3C;
    tx_start = 1;
    $display("[t=%0t] UART TX start byte=0x%h", $time, tx_data);
    @(posedge clk);
    tx_start = 0;

    repeat (26) @(posedge clk);
    $display("[t=%0t] UART TX complete", $time);
    $finish;
  end
endmodule
`,
      },
    ],
  },
];

export function createProjectFromSample(sampleId: string): DigitalProject {
  const sample = DIGITAL_SAMPLES.find((s) => s.id === sampleId) ?? DIGITAL_SAMPLES[0];
  return {
    version: 1,
    name: sample.name,
    topModule: sample.topModule,
    activeFileId: sample.files[sample.files.length - 1]?.id ?? sample.files[0].id,
    files: sample.files.map((f) => ({ ...f })),
    watchedSignals: [...sample.watchedSignals],
    settings: {
      inputMode: 'auto',
      maxSimTime: 2000,
      radix: 'hex',
    },
  };
}
